import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  computeEffectiveMemoryScore,
  computeTemporalDecayMultiplier,
  MemoryStore,
  normalizeMemoryScope,
  writeMemoryMarkdownAtomic,
} from '../src/memory/index.ts';
import { proposeSkillCandidates } from '../src/skill-loader/candidates.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'the-core.ts');

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Dual-Memory Upgrade: Scope isolation, Temporal Decay, and Reinforcement', () => {
  it('normalizes valid scopes and rejects traversal or invalid scopes fail-closed', () => {
    assert.equal(normalizeMemoryScope(), 'global');
    assert.equal(normalizeMemoryScope(''), 'global');
    assert.equal(normalizeMemoryScope('GLOBAL'), 'global');
    assert.equal(normalizeMemoryScope('my-app'), 'project:my-app');
    assert.equal(normalizeMemoryScope('project:Demo_App.1'), 'project:demo_app.1');
    assert.throws(() => normalizeMemoryScope('project:../escape'));
    assert.throws(() => normalizeMemoryScope('project:bad/slug'));
  });

  it('isolates memory search and duplicate detection by project scope while keeping global shared', () => {
    const rootDir = makeTempDir('the-core-scope-');
    const store = new MemoryStore({ rootDir });
    try {
      const globalSaved = store.save({
        title: 'Global SQLite WAL rule',
        content: 'Root cause: lock contention. Fix pattern: enable PRAGMA journal_mode=WAL and busy_timeout=5000.',
        tags: ['sqlite', 'wal'],
        verified: true,
        scope: 'global',
      });
      const alphaSaved = store.save({
        title: 'Alpha SQLite WAL note',
        content: 'Root cause: slow queries. Fix pattern: add composite index on alpha_events(ts, id).',
        tags: ['sqlite', 'index'],
        verified: true,
        scope: 'project:alpha',
      });
      const betaSameContent = store.save({
        title: 'Beta SQLite WAL note',
        content: 'Root cause: slow queries. Fix pattern: add composite index on alpha_events(ts, id).',
        tags: ['sqlite', 'index'],
        verified: true,
        scope: 'project:beta',
      });
      assert.equal(globalSaved.saved, true);
      assert.equal(alphaSaved.saved, true);
      assert.equal(betaSameContent.saved, true);

      const alphaHits = store.search('SQLite', { scope: 'project:alpha' });
      const alphaIds = alphaHits.hits.map((h) => h.entry.id);
      assert.ok(alphaIds.includes(globalSaved.entry.id));
      assert.ok(alphaIds.includes(alphaSaved.entry.id));
      assert.ok(!alphaIds.includes(betaSameContent.entry.id));

      const exactAlpha = store.search('SQLite', { scope: 'project:alpha', exactScope: true });
      assert.deepEqual(
        exactAlpha.hits.map((h) => h.entry.id),
        [alphaSaved.entry.id],
      );
    } finally {
      store.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('prevents skills propose from merging lessons across different project scopes', () => {
    const rootDir = makeTempDir('the-core-skill-scope-');
    const store = new MemoryStore({ rootDir });
    try {
      store.save({
        title: 'Alpha worker timeout fix',
        content: 'Root cause: missing AbortController. Fix pattern: wrap fetch with AbortSignal.timeout(5000).',
        tags: ['worker', 'timeout'],
        verified: true,
        scope: 'project:alpha',
      });
      store.save({
        title: 'Beta worker timeout fix',
        content: 'Root cause: missing socket timeout. Fix pattern: configure idleTimeout on edge worker socket.',
        tags: ['worker', 'timeout'],
        verified: true,
        scope: 'project:beta',
      });
      store.save({
        title: 'Alpha worker retry backoff',
        content: 'Root cause: burst 429 errors. Fix pattern: add jittered exponential backoff for worker retries.',
        tags: ['worker', 'retry'],
        verified: true,
        scope: 'project:alpha',
      });
    } finally {
      store.close();
    }

    try {
      const res = proposeSkillCandidates({ rootDir, minLessons: 2 });
      assert.equal(res.created.length, 1);
      assert.equal(res.created[0].scope, 'project:alpha');
      assert.equal(res.created[0].lessonCount, 2);

      const betaOnly = proposeSkillCandidates({ rootDir, scope: 'project:beta', minLessons: 1 });
      assert.equal(betaOnly.evaluatedLessons, 1);
      assert.equal(betaOnly.created.length, 1);
      assert.equal(betaOnly.created[0].scope, 'project:beta');
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it('applies temporal decay and reinforcement scoring and supports reinforce CLI + reinforceOnDuplicate', () => {
    const nowMs = Date.parse('2026-12-25T00:00:00.000Z');
    const staleDate = '2026-06-01T00:00:00.000Z';
    const freshDate = '2026-12-24T00:00:00.000Z';

    assert.ok(computeTemporalDecayMultiplier(staleDate, nowMs) < computeTemporalDecayMultiplier(freshDate, nowMs));
    const baseStale = computeEffectiveMemoryScore({ importance: 0.9, updatedAt: staleDate, reinforceCount: 0 }, { nowMs });
    const boostedStale = computeEffectiveMemoryScore({ importance: 0.9, updatedAt: staleDate, reinforceCount: 3 }, { nowMs });
    assert.ok(boostedStale.effectiveScore > baseStale.effectiveScore);

    const rootDir = makeTempDir('the-core-decay-');
    const store = new MemoryStore({ rootDir });
    try {
      const staleEntry = {
        id: 'stale-sqlite-lesson',
        title: 'Stale SQLite lesson',
        tags: ['sqlite', 'perf'],
        importance: 0.85,
        verified: true,
        status: 'active' as const,
        scope: 'global',
        reinforceCount: 0,
        source: 'local',
        createdAt: staleDate,
        updatedAt: staleDate,
        content: 'Root cause: old index pattern. Fix pattern: keep covering index small.',
      };
      const freshEntry = {
        id: 'fresh-sqlite-lesson',
        title: 'Fresh SQLite lesson',
        tags: ['sqlite', 'perf'],
        importance: 0.85,
        verified: true,
        status: 'active' as const,
        scope: 'global',
        reinforceCount: 0,
        source: 'local',
        createdAt: freshDate,
        updatedAt: freshDate,
        content: 'Root cause: new index pattern. Fix pattern: use partial index for active rows.',
      };
      writeMemoryMarkdownAtomic(store.markdownDir, staleEntry);
      writeMemoryMarkdownAtomic(store.markdownDir, freshEntry);
      store.rebuildFromMarkdown();

      const recent = store.search('', { nowMs });
      assert.equal(recent.hits[0]?.entry.id, 'fresh-sqlite-lesson');
      assert.ok((recent.hits[0]?.effectiveScore ?? 0) > (recent.hits[1]?.effectiveScore ?? 0));

      const dup = store.save({
        title: 'Duplicate stale lesson',
        content: staleEntry.content,
        tags: ['sqlite'],
        verified: true,
        reinforceOnDuplicate: true,
      });
      assert.equal(dup.saved, false);
      assert.equal(dup.status, 'duplicate');
      if (dup.status === 'duplicate') {
        assert.equal(dup.reinforced, true);
        assert.equal(dup.reinforceCount, 1);
      }

      const cliOut = execFileSync(
        process.execPath,
        [CLI_PATH, 'learning', 'reinforce', 'stale-sqlite-lesson', '--root', rootDir, '--json'],
        { encoding: 'utf8' },
      );
      const parsed = JSON.parse(cliOut) as { ok: boolean; reinforceCount: number };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.reinforceCount, 2);
    } finally {
      store.close();
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });
});
