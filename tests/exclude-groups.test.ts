import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { GroupCircuitBreaker } from '../src/circuit-breaker/index.ts';
import {
  getDefaultRoutingConfigPath,
  loadRoutingConfigFile,
  RoutingConfigStore,
} from '../src/config/index.ts';
import { DynamicRouter, RouterExhaustedError } from '../src/router/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'the-core.ts');
const EXAMPLE_CONFIG = getDefaultRoutingConfigPath();

function runCli(args: string[]) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
  });
}

describe('DynamicRouter & CLI --exclude-groups (fail-closed)', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'agy-v3-excl-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('preserves 100% backward compatibility when excludeGroups is omitted', () => {
    const store = new RoutingConfigStore({ configPath: EXAMPLE_CONFIG });
    try {
      const router = new DynamicRouter({ configStore: store });
      const decision = router.route({ tier: 'high' });
      assert.equal(decision.effectiveTier, 'high');
      assert.equal(decision.groupId, 'heavy-high');
      assert.equal(decision.isFallback, false);
      assert.equal(decision.isCrossTierFallback, false);
      assert.deepEqual(decision.excludedGroups, []);
    } finally {
      store.close();
    }
  });

  it('falls back to next group in same tier and across tiers when groups are excluded', () => {
    const store = new RoutingConfigStore({ configPath: EXAMPLE_CONFIG });
    try {
      const router = new DynamicRouter({ configStore: store });

      const sameTier = router.route({ tier: 'high', excludeGroups: ['heavy-high'] });
      assert.equal(sameTier.effectiveTier, 'high');
      assert.equal(sameTier.groupId, 'heavy-medium');
      assert.equal(sameTier.isFallback, true);
      assert.equal(sameTier.isCrossTierFallback, false);
      assert.deepEqual(sameTier.excludedGroups, ['heavy-high']);

      const crossTier = router.route({
        tier: 'high',
        excludeGroups: [' heavy-high ', '', 'heavy-medium', 'heavy-high'],
      });
      assert.equal(crossTier.effectiveTier, 'medium');
      assert.equal(crossTier.groupId, 'light-low');
      assert.equal(crossTier.isFallback, true);
      assert.equal(crossTier.isCrossTierFallback, true);
      assert.deepEqual(crossTier.excludedGroups, ['heavy-high', 'heavy-medium']);
    } finally {
      store.close();
    }
  });

  it('fails closed with RouterExhaustedError when all groups are excluded, disabled, or open', () => {
    const store = new RoutingConfigStore({ configPath: EXAMPLE_CONFIG });
    try {
      const cfg = store.getConfig();
      const breaker = new GroupCircuitBreaker({ policy: cfg.breaker });
      const router = new DynamicRouter({ configStore: store, breaker });

      // All active groups excluded -> exhausted
      assert.throws(
        () =>
          router.route({
            tier: 'high',
            excludeGroups: ['heavy-high', 'heavy-medium', 'light-low', 'fast-low'],
          }),
        (err: unknown) => {
          assert.ok(err instanceof RouterExhaustedError);
          assert.equal(err.code, 'ROUTER_EXHAUSTED');
          assert.equal(err.tier, 'high');
          assert.deepEqual(err.excludedGroups, [
            'heavy-high',
            'heavy-medium',
            'light-low',
            'fast-low',
          ]);
          return true;
        },
      );

      // Combination of excluded + OPEN breaker (remaining groups unavailable)
      breaker.recordQuotaExhausted('light-low', 'quota exhausted');
      breaker.recordQuotaExhausted('fast-low', 'quota exhausted');
      assert.throws(
        () =>
          router.route({
            tier: 'high',
            excludeGroups: ['heavy-high', 'heavy-medium'],
          }),
        (err: unknown) => {
          assert.ok(err instanceof RouterExhaustedError);
          assert.equal(err.code, 'ROUTER_EXHAUSTED');
          assert.ok(err.retryAfterMs > 0);
          assert.deepEqual(err.excludedGroups, ['heavy-high', 'heavy-medium']);
          assert.deepEqual(err.attemptedGroups, ['light-low', 'fast-low']);
          return true;
        },
      );
    } finally {
      store.close();
    }
  });

  it('supports CLI --exclude-groups (CSV, whitespace, repeated, =) and emits structured JSON errors', () => {
    const csvRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--exclude-groups',
      ' heavy-high , , heavy-medium ',
      '--json',
    ]);
    assert.equal(csvRes.status, 0);
    assert.equal(csvRes.stderr, '');
    const csvJson = JSON.parse(csvRes.stdout) as {
      ok: boolean;
      effectiveTier: string;
      groupId: string;
      isCrossTierFallback: boolean;
      excludedGroups: string[];
    };
    assert.equal(csvJson.ok, true);
    assert.equal(csvJson.effectiveTier, 'medium');
    assert.equal(csvJson.groupId, 'light-low');
    assert.equal(csvJson.isCrossTierFallback, true);
    assert.deepEqual(csvJson.excludedGroups, ['heavy-high', 'heavy-medium']);

    const repRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--exclude-groups',
      'heavy-high',
      '--exclude-groups=heavy-medium,light-low',
      '--json',
    ]);
    assert.equal(repRes.status, 0);
    assert.equal(repRes.stderr, '');
    const repJson = JSON.parse(repRes.stdout) as {
      ok: boolean;
      effectiveTier: string;
      groupId: string;
      excludedGroups: string[];
    };
    assert.equal(repJson.ok, true);
    assert.equal(repJson.effectiveTier, 'low');
    assert.equal(repJson.groupId, 'fast-low');
    assert.deepEqual(repJson.excludedGroups, ['heavy-high', 'heavy-medium', 'light-low']);

    const exhaustedRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--exclude-groups',
      'heavy-high,heavy-medium,light-low,fast-low',
      '--json',
    ]);
    assert.equal(exhaustedRes.status, 1);
    assert.equal(exhaustedRes.stderr, '');
    const exhaustedJson = JSON.parse(exhaustedRes.stdout) as {
      ok: boolean;
      error: {
        code: string;
        tier: string;
        retryAfterMs: number;
        attemptedGroups: string[];
        excludedGroups: string[];
      };
    };
    assert.equal(exhaustedJson.ok, false);
    assert.equal(exhaustedJson.error.code, 'ROUTER_EXHAUSTED');
    assert.equal(exhaustedJson.error.tier, 'high');
    assert.equal(exhaustedJson.error.retryAfterMs, 0);
    assert.deepEqual(exhaustedJson.error.attemptedGroups, []);
    assert.deepEqual(exhaustedJson.error.excludedGroups, [
      'heavy-high',
      'heavy-medium',
      'light-low',
      'fast-low',
    ]);

    // Combine --exclude-groups with --breaker-db
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'breaker.sqlite');
    const cfg = loadRoutingConfigFile(EXAMPLE_CONFIG);
    const cb = new GroupCircuitBreaker({ dbPath, policy: cfg.breaker });
    cb.recordQuotaExhausted('heavy-medium', 'quota hit');
    cb.close();

    const comboRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--breaker-db',
      dbPath,
      '--exclude-groups',
      'heavy-high',
      '--json',
    ]);
    assert.equal(comboRes.status, 0);
    assert.equal(comboRes.stderr, '');
    const comboJson = JSON.parse(comboRes.stdout) as {
      ok: boolean;
      groupId: string;
      excludedGroups: string[];
      breakerPersistence: { mode: string; degraded: boolean };
    };
    assert.equal(comboJson.ok, true);
    assert.equal(comboJson.groupId, 'light-low');
    assert.deepEqual(comboJson.excludedGroups, ['heavy-high']);
    assert.equal(comboJson.breakerPersistence.mode, 'sqlite');
    assert.equal(comboJson.breakerPersistence.degraded, false);

    // Missing value for --exclude-groups -> INVALID_USAGE
    const missingValRes = runCli(['route', 'high', '--exclude-groups', '--json']);
    assert.equal(missingValRes.status, 1);
    const missingValJson = JSON.parse(missingValRes.stdout) as {
      ok: boolean;
      error: { code: string };
    };
    assert.equal(missingValJson.ok, false);
    assert.equal(missingValJson.error.code, 'INVALID_USAGE');
  });
});
