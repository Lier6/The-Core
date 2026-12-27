import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, before, describe, it } from 'node:test';
import { inspectMemoryDriftReadOnly, MemoryStore } from '../src/memory/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'the-core.ts');

function runCli(args: string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
    env: env ?? process.env,
  });
}

describe('CLI JSON standardization, error envelope, handoff --json, and migrated memory', () => {
  // A fresh clone has no SQLite index (gitignored); build it so these tests do not depend on local state.
  before(() => {
    const store = new MemoryStore({ rootDir: REPO_ROOT });
    try {
      store.rebuildFromMarkdown();
    } finally {
      store.close();
    }
  });

  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'agy-v3-cli-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('supports config validate --json for valid configs and emits clean JSON error envelope on invalid configs', () => {
    const okRes = runCli(['config', 'validate', '--json']);
    assert.equal(okRes.status, 0);
    assert.equal(okRes.stderr, '');
    const okJson = JSON.parse(okRes.stdout) as {
      ok: boolean;
      schemaVersion: number;
      groupCount: number;
      tierCount: number;
    };
    assert.equal(okJson.ok, true);
    assert.equal(okJson.schemaVersion, 3);
    assert.ok(okJson.groupCount >= 4);
    assert.equal(okJson.tierCount, 4);

    const dir = makeTempDir();
    const badCfgPath = path.join(dir, 'bad.json');
    fs.writeFileSync(badCfgPath, JSON.stringify({ schemaVersion: 99, groups: {}, tiers: {} }), 'utf8');

    const badRes = runCli(['config', 'validate', '--config', badCfgPath, '--json']);
    assert.equal(badRes.status, 2);
    assert.equal(badRes.stderr, '');
    const badJson = JSON.parse(badRes.stdout) as {
      ok: boolean;
      error: { code: string; message: string; details?: string[] };
    };
    assert.equal(badJson.ok, false);
    assert.equal(badJson.error.code, 'CONFIG_INVALID');
    assert.ok(Array.isArray(badJson.error.details) && badJson.error.details.length > 0);
  });

  it('emits clean redacted JSON error envelope for usage errors and secret leaks', () => {
    const badTier = runCli(['route', 'unknown-tier', '--json']);
    assert.equal(badTier.status, 1);
    assert.equal(badTier.stderr, '');
    const tierErr = JSON.parse(badTier.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(tierErr.ok, false);
    assert.equal(tierErr.error.code, 'INVALID_USAGE');

    const badSkillsSub = runCli(['skills', 'nope', '--json']);
    assert.equal(badSkillsSub.status, 1);
    assert.equal(badSkillsSub.stderr, '');
    const skillErr = JSON.parse(badSkillsSub.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(skillErr.ok, false);
    assert.equal(skillErr.error.code, 'INVALID_USAGE');

    const dir = makeTempDir();
    const fakeSecret = 'sk-clileaktestsecret1234567890abcd';
    const leakyCfgPath = path.join(dir, 'leaky.json');
    const baseCfg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'config', 'routing.example.json'), 'utf8'),
    ) as { groups: Record<string, Record<string, unknown>> };
    baseCfg.groups['heavy-high'].apiKey = fakeSecret;
    fs.writeFileSync(leakyCfgPath, JSON.stringify(baseCfg, null, 2), 'utf8');

    const leakRes = runCli(['config', 'validate', '--config', leakyCfgPath, '--json']);
    assert.equal(leakRes.status, 21);
    assert.equal(leakRes.stderr, '');
    assert.equal(leakRes.stdout.includes(fakeSecret), false);
    const leakJson = JSON.parse(leakRes.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(leakJson.ok, false);
    assert.equal(leakJson.error.code, 'SAFETY_BLOCKED');
  });

  it('exposes structured handoff --json output for direct the-assistant consumption', () => {
    const emptySkills = makeTempDir('agy-v3-handoff-skills-');
    const res = runCli([
      'handoff',
      '--root',
      REPO_ROOT,
      '--skills-root',
      emptySkills,
      '--tier',
      'medium',
      '--query',
      'stream-json',
      '--limit',
      '3',
      '--json',
    ]);
    assert.equal(res.status, 0);
    assert.equal(res.stderr, '');
    const payload = JSON.parse(res.stdout) as {
      ok: boolean;
      git: { branch: string; headShort: string } | null;
      routing: { decision: { effectiveTier: string; groupId: string; modelId: string } };
      memory: { totalCount: number; strategy: string; hits: Array<{ id: string }> };
      skills: { loadedCount: number; blockedCount: number };
      compactText: string;
    };
    assert.equal(payload.ok, true);
    assert.ok(payload.git && payload.git.branch.length > 0);
    assert.equal(payload.routing.decision.effectiveTier, 'medium');
    assert.ok(payload.routing.decision.modelId.length > 0);
    assert.ok(payload.memory.totalCount >= 2);
    const drift = inspectMemoryDriftReadOnly({ rootDir: REPO_ROOT });
    assert.equal(drift.indexCount, payload.memory.totalCount);
    assert.equal(drift.inSync, true);
    assert.equal(payload.memory.hits[0]?.id, 'agy-cli-stdin-and-effort-normalization');
    assert.equal(payload.skills.loadedCount, 0);
    assert.equal(payload.skills.blockedCount, 0);
    assert.ok(payload.compactText.includes(`[HANDOFF — ${path.basename(REPO_ROOT)}]`));
  });

  it('indexes sample lessons from data/memory/*.md into SQLite FTS5 with fallback support', () => {
    const store = new MemoryStore({ rootDir: REPO_ROOT, indexPath: ':memory:' });
    try {
      const drift = inspectMemoryDriftReadOnly({ rootDir: REPO_ROOT });
      const rebuilt = store.rebuildFromMarkdown();
      assert.ok(drift.markdownCount >= 2);
      assert.equal(rebuilt.indexedCount, drift.markdownCount);
      assert.equal(drift.inSync, true);
      assert.deepEqual(rebuilt.skippedFiles, []);

      const ftsHit = store.search('stream-json');
      assert.ok(ftsHit.strategy === 'fts5' || ftsHit.strategy === 'fts5_or');
      assert.equal(ftsHit.hits[0]?.entry.id, 'agy-cli-stdin-and-effort-normalization');

      const usageHit = store.search('remaining_fraction');
      assert.ok(usageHit.hits.some((h) => h.entry.id === 'agy-usage-json-schema-remaining-fraction-reset-time'));

      const punctFallback = store.search('*** ::: ()');
      assert.equal(punctFallback.strategy, 'like_fallback');
      assert.deepEqual(punctFallback.hits, []);
    } finally {
      store.close();
    }
  });
});
