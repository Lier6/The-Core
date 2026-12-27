import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildInsight, runSelfcheck } from '../src/diagnostics/index.ts';
import {
  computeEffectiveMemoryScore,
  inspectMemoryDriftReadOnly,
  MemoryStore,
  writeMemoryMarkdownAtomic,
} from '../src/memory/index.ts';
import { SafetyError } from '../src/safety/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'the-core.ts');
const EXAMPLE_CONFIG = path.join(REPO_ROOT, 'config', 'routing.example.json');

function runCli(args: string[], extraEnv?: Record<string, string>) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

describe('Locked lessons', () => {
  it('refuses every rewrite path and keeps the lesson searchable after rebuild', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v3-lock-'));
    const store = new MemoryStore({ rootDir: root });
    try {
      const input = {
        title: 'Deploy before reporting fixed',
        content: 'Root cause: stale daemon. Fix: deploy, restart, verify the running copy.',
        tags: ['ops'],
        verified: true,
      };
      const first = store.save(input);
      assert.ok(first.saved);
      const id = first.entry.id;
      const locked = store.lock(id);
      assert.equal(locked.locked, true);
      assert.equal(store.getById(id)?.locked, true);
      assert.deepEqual(
        store.listLocked().map((e) => e.id),
        [id],
      );
      const before = fs.readFileSync(locked.filePath, 'utf8');
      const changed = { ...input, content: 'Root cause: other. Fix: overwrite the old lesson text.' };

      assert.throws(() => store.save({ ...changed, id }), SafetyError);
      assert.throws(() => store.save({ ...changed, allowOverwrite: true }), SafetyError);
      assert.throws(() => store.reinforce(id), SafetyError);
      assert.throws(() => store.archive(id), SafetyError);
      assert.throws(() => store.supersede(id), SafetyError);
      assert.throws(() => store.promoteToSkill(id, 'ops-patterns'), SafetyError);
      assert.throws(() => store.lock(id), SafetyError);
      assert.equal(store.save({ ...input, reinforceOnDuplicate: true }).status, 'duplicate');

      const sameTitle = store.save(changed);
      assert.ok(sameTitle.saved);
      assert.notEqual(sameTitle.entry.id, id);
      assert.equal(fs.readFileSync(locked.filePath, 'utf8'), before);

      store.rebuildFromMarkdown();
      const hits = store.search('stale daemon').hits;
      assert.ok(hits.some((h) => h.entry.id === id && h.entry.locked === true));
      const drift = inspectMemoryDriftReadOnly({ rootDir: root });
      assert.equal(drift.inSync, true);
      assert.equal(drift.lockedCount, 1);
      assert.deepEqual(drift.shadowedLockedIds, []);
    } finally {
      store.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('exempts locked lessons from temporal decay', () => {
    const nowMs = Date.parse('2026-12-27T00:00:00.000Z');
    const oldDate = '2026-06-01T00:00:00.000Z';
    const unlocked = computeEffectiveMemoryScore(
      { importance: 0.9, updatedAt: oldDate, locked: false },
      { nowMs },
    );
    const locked = computeEffectiveMemoryScore(
      { importance: 0.9, updatedAt: oldDate, locked: true },
      { nowMs },
    );
    assert.ok(unlocked.decayMultiplier < 1);
    assert.equal(locked.decayMultiplier, 1);
    assert.ok(locked.effectiveScore > unlocked.effectiveScore);

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'the-core-lock-decay-'));
    const store = new MemoryStore({ rootDir: root });
    try {
      const base = {
        tags: ['ops', 'sqlite'],
        importance: 0.9,
        verified: true,
        status: 'active' as const,
        scope: 'global',
        reinforceCount: 0,
        source: 'local',
        createdAt: oldDate,
        updatedAt: oldDate,
      };
      writeMemoryMarkdownAtomic(store.markdownDir, {
        ...base,
        id: 'old-unlocked',
        title: 'Old unlocked sqlite ops lesson',
        content: 'Root cause: lock wait.\nFix: tune busy timeout for unlocked sqlite lesson.',
      });
      writeMemoryMarkdownAtomic(store.markdownDir, {
        ...base,
        id: 'old-locked',
        title: 'Old locked sqlite ops lesson',
        content: 'Root cause: lock wait.\nFix: tune busy timeout for locked sqlite lesson.',
      });
      store.rebuildFromMarkdown();
      store.lock('old-locked');
      const res = store.search('busy timeout sqlite', { nowMs });
      assert.equal(res.hits[0]?.entry.id, 'old-locked');
      assert.equal(res.hits[0]?.entry.locked, true);
      assert.ok((res.hits[0]?.effectiveScore ?? 0) > (res.hits[1]?.effectiveScore ?? 0));
    } finally {
      store.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects manual lock-directory drift and shadowed unlocked files without double counting', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'the-core-lock-drift-'));
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-core-lock-skills-'));
    const store = new MemoryStore({ rootDir: root });
    try {
      const saved = store.save({
        id: 'manual-move',
        title: 'Manual move lesson',
        content: 'Root cause: drift.\nFix: detect lock flag mismatch in drift check.',
        tags: ['ops'],
        verified: true,
      });
      assert.ok(saved.saved);
      const lockedDir = path.join(store.markdownDir, 'locked');
      fs.mkdirSync(lockedDir, { recursive: true });
      const lockedPath = path.join(lockedDir, 'manual-move.md');
      fs.renameSync(saved.filePath, lockedPath);

      const driftAfterMove = inspectMemoryDriftReadOnly({ rootDir: root });
      assert.equal(driftAfterMove.inSync, false);
      assert.ok(driftAfterMove.staleInIndex.includes('manual-move'));
      assert.equal(driftAfterMove.lockedCount, 1);

      store.rebuildFromMarkdown();
      assert.equal(inspectMemoryDriftReadOnly({ rootDir: root }).inSync, true);

      // Shadowed unlocked copy with same id
      fs.writeFileSync(saved.filePath, fs.readFileSync(lockedPath, 'utf8'), 'utf8');
      const shadowDrift = inspectMemoryDriftReadOnly({ rootDir: root });
      assert.equal(shadowDrift.markdownCount, 1);
      assert.deepEqual(shadowDrift.shadowedLockedIds, ['manual-move']);
      const report = runSelfcheck({
        rootDir: root,
        configPath: EXAMPLE_CONFIG,
        skillRoots: [skillsDir],
      });
      assert.ok(report.checks.some((c) => c.code === 'CORE-2005' && c.severity === 'WARN'));
      const insight = buildInsight({
        rootDir: root,
        configPath: EXAMPLE_CONFIG,
        skillRoots: [skillsDir],
      });
      assert.deepEqual(insight.memory.shadowedLockedIds, ['manual-move']);
      assert.ok(
        insight.insights.some((i) => i.code === 'INSIGHT-MEMORY-SHADOWED-LOCKED' && i.severity === 'WARN'),
      );
    } finally {
      store.close();
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(skillsDir, { recursive: true, force: true });
    }
  });

  it('enforces fail-closed unlock guards in store and CLI, and handles flag ordering', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'the-core-unlock-'));
    const store = new MemoryStore({ rootDir: root });
    try {
      const saved = store.save({
        id: 'unlock-me',
        title: 'Rule that can be unlocked by operator',
        content: 'Root cause: temp constraint.\nFix: require opt-in env, confirmation id, and reason.',
        tags: ['ops'],
        verified: true,
      });
      assert.ok(saved.saved);
      store.close();

      // Flag order: --root before <id>
      const lockCli = runCli(['learning', 'lock', '--root', root, 'unlock-me', '--json']);
      assert.equal(lockCli.status, 0, lockCli.stderr || lockCli.stdout);
      assert.equal(JSON.parse(lockCli.stdout).locked, true);

      const listedCli = runCli(['learning', 'locked', '--root', root, '--json']);
      assert.equal(listedCli.status, 0, listedCli.stderr || listedCli.stdout);
      const listed = JSON.parse(listedCli.stdout) as { count: number; entries: Array<{ id: string }> };
      assert.equal(listed.count, 1);
      assert.equal(listed.entries[0]?.id, 'unlock-me');

      // Store guards
      const s2 = new MemoryStore({ rootDir: root });
      try {
        assert.throws(
          () => s2.unlock('unlock-me', { confirmId: 'unlock-me', reason: 'outdated rule', allowUnlock: false }),
          SafetyError,
        );
        assert.throws(
          () => s2.unlock('unlock-me', { confirmId: 'wrong-id', reason: 'outdated rule', allowUnlock: true }),
          SafetyError,
        );
        assert.throws(
          () => s2.unlock('unlock-me', { confirmId: 'unlock-me', reason: 'no', allowUnlock: true }),
          SafetyError,
        );
        assert.throws(
          () =>
            s2.unlock('unlock-me', {
              confirmId: 'unlock-me',
              reason: 'token ghp_FakeSecretToken1234567890abcd',
              allowUnlock: true,
            }),
          SafetyError,
        );
        // Existing unlocked file collision
        const destPath = path.join(s2.markdownDir, 'unlock-me.md');
        fs.writeFileSync(destPath, 'collision placeholder', 'utf8');
        assert.throws(
          () => s2.unlock('unlock-me', { confirmId: 'unlock-me', reason: 'outdated rule', allowUnlock: true }),
          SafetyError,
        );
        fs.rmSync(destPath, { force: true });
      } finally {
        s2.close();
      }

      // CLI blocked without env opt-in
      const blocked = runCli(
        [
          'learning',
          'unlock',
          'unlock-me',
          '--confirm-unlock',
          'unlock-me',
          '--reason',
          'outdated rule',
          '--root',
          root,
          '--json',
        ],
        { THE_CORE_ALLOW_UNLOCK: '' },
      );
      assert.equal(blocked.status, 21, blocked.stderr || blocked.stdout);
      assert.equal(JSON.parse(blocked.stdout).error.code, 'SAFETY_BLOCKED');

      // CLI succeeds with env opt-in + exact confirmation + reason
      const unlocked = runCli(
        [
          'learning',
          'unlock',
          'unlock-me',
          '--confirm-unlock',
          'unlock-me',
          '--reason',
          'outdated rule',
          '--root',
          root,
          '--json',
        ],
        { THE_CORE_ALLOW_UNLOCK: '1' },
      );
      assert.equal(unlocked.status, 0, unlocked.stderr || unlocked.stdout);
      assert.equal(JSON.parse(unlocked.stdout).unlocked, true);

      const checkSync = runCli(['learning', 'sync', '--check', '--root', root, '--json']);
      assert.equal(checkSync.status, 0, checkSync.stderr || checkSync.stdout);
      assert.equal(JSON.parse(checkSync.stdout).inSync, true);

      const s3 = new MemoryStore({ rootDir: root });
      try {
        assert.equal(s3.getById('unlock-me')?.locked, false);
        assert.equal(s3.archive('unlock-me').status, 'archived');
      } finally {
        s3.close();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('backfills locked=1 when opening a legacy or pre-backfill SQLite index with locked file_path rows', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'the-core-lock-migrate-'));
    let reopened: MemoryStore | undefined;
    try {
      const store = new MemoryStore({ rootDir: root });
      const saved = store.save({
        id: 'legacy-locked',
        title: 'Legacy locked lesson',
        content: 'Root cause: missing locked column backfill.\nFix: backfill locked=1 from file_path on open.',
        tags: ['ops', 'sqlite'],
        verified: true,
      });
      assert.ok(saved.saved);
      store.lock('legacy-locked');
      store.getDatabase().exec("UPDATE memory_entries SET locked = 0 WHERE id = 'legacy-locked'");
      store.close();

      reopened = new MemoryStore({ rootDir: root });
      assert.deepEqual(
        reopened.listLocked().map((e) => e.id),
        ['legacy-locked'],
      );
      assert.equal(reopened.getById('legacy-locked')?.locked, true);
      assert.equal(inspectMemoryDriftReadOnly({ rootDir: root }).inSync, true);
    } finally {
      reopened?.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
