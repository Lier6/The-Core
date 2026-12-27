import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  getDefaultRoutingConfigPath,
  loadRoutingConfigFile,
  RoutingConfigStore,
  validateRoutingConfig,
} from '../src/config/index.ts';
import { GroupCircuitBreaker } from '../src/circuit-breaker/index.ts';
import { DynamicRouter } from '../src/router/index.ts';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Config & Dynamic 2-Tier Router (with hot-reload)', () => {
  const tempDirs: string[] = [];
  const stores: RoutingConfigStore[] = [];

  function makeTempDir(prefix = 'agy-v3-config-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function writeJson(filePath: string, data: unknown): void {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()!.close();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('loads default routing.example.json with neutral load-tier groups and disabled claude/codex scaffolds', () => {
    const cfg = loadRoutingConfigFile(getDefaultRoutingConfigPath());
    assert.equal(cfg.schemaVersion, 3);
    assert.ok(cfg.groups['heavy-high']);
    assert.ok(cfg.groups['heavy-medium']);
    assert.ok(cfg.groups['light-low']);
    assert.ok(cfg.groups['fast-low']);
    assert.equal(cfg.groups['heavy-high'].loadTier, 'heavy');
    assert.equal(cfg.groups['heavy-high'].reasoning, 'high');
    assert.equal(cfg.groups['heavy-medium'].loadTier, 'heavy');
    assert.equal(cfg.groups['heavy-medium'].reasoning, 'medium');
    assert.equal(cfg.groups['light-low'].loadTier, 'light');
    assert.equal(cfg.groups['light-low'].reasoning, 'low');
    assert.equal(cfg.groups['fast-low'].loadTier, 'fast');
    assert.equal(cfg.groups['fast-low'].reasoning, 'low');
    assert.ok(cfg.groups.claude);
    assert.equal(cfg.groups.claude.disabled, true);
    assert.equal(cfg.groups.claude.enabled, false);
    assert.ok(cfg.groups.codex);
    assert.equal(cfg.groups.codex.disabled, true);
    assert.equal(cfg.groups.codex.enabled, false);

    const store = new RoutingConfigStore({ configPath: getDefaultRoutingConfigPath() });
    stores.push(store);
    const router = new DynamicRouter({ configStore: store });

    const high = router.route({ tier: 'high' });
    assert.equal(high.effectiveTier, 'high');
    assert.equal(high.groupId, 'heavy-high');
    assert.equal(high.modelId, 'heavy-high');

    const medium = router.route({ tier: 'medium' });
    assert.equal(medium.effectiveTier, 'medium');
    assert.equal(medium.groupId, 'heavy-medium');
    assert.equal(medium.modelId, 'heavy-medium');

    const low = router.route({ tier: 'low' });
    assert.equal(low.effectiveTier, 'low');
    assert.equal(low.groupId, 'light-low');
    assert.equal(low.modelId, 'light-low');

    const fast = router.route({ tier: 'fast' });
    assert.equal(fast.effectiveTier, 'fast');
    assert.equal(fast.groupId, 'fast-low');
    assert.equal(fast.modelId, 'fast-low');
  });

  it('hot-reloads new model groups (heavy-v2) on disk without restart', async () => {
    const dir = makeTempDir();
    const cfgPath = path.join(dir, 'routing.json');
    const baseCfg = loadRoutingConfigFile(getDefaultRoutingConfigPath());
    writeJson(cfgPath, baseCfg);

    let reloadEvents = 0;
    const store = new RoutingConfigStore({
      configPath: cfgPath,
      debounceMs: 30,
      onReload: () => {
        reloadEvents += 1;
      },
    });
    stores.push(store);
    const router = new DynamicRouter({ configStore: store });

    assert.equal(router.route({ tier: 'high' }).groupId, 'heavy-high');
    assert.equal(store.getVersion(), 1);

    // Edit config to introduce a brand new group "heavy-v2" and promote it to top of "high"
    const updatedCfg = structuredClone(baseCfg) as {
      groups: Record<string, unknown>;
      tiers: { high: { groups: string[]; fallbackTiers: string[] } };
    };
    updatedCfg.groups['heavy-v2'] = {
      provider: 'agy-cli',
      loadTier: 'heavy',
      reasoning: 'high',
      models: ['heavy-v2-high', 'heavy-v2-fast'],
      defaultModel: 'heavy-v2-high',
      enabled: true,
    };
    updatedCfg.tiers.high.groups = ['heavy-v2', 'heavy-high', 'heavy-medium'];
    await delay(20);
    writeJson(cfgPath, updatedCfg);

    const decision = router.route({ tier: 'high' });
    assert.equal(decision.groupId, 'heavy-v2');
    assert.equal(decision.modelId, 'heavy-v2-high');
    assert.equal(store.getVersion(), 2);
    assert.equal(reloadEvents, 1);
  });

  it('supports fs.watch automatic hot-reload and fails safe on corrupt/secret edits', async () => {
    const dir = makeTempDir();
    const cfgPath = path.join(dir, 'routing.watch.json');
    const baseCfg = loadRoutingConfigFile(getDefaultRoutingConfigPath());
    writeJson(cfgPath, baseCfg);

    const errors: string[] = [];
    const store = new RoutingConfigStore({
      configPath: cfgPath,
      autoWatch: true,
      debounceMs: 25,
      onReloadError: (err) => errors.push(err.message),
    });
    stores.push(store);
    const router = new DynamicRouter({ configStore: store });

    // Inject malformed JSON -> must keep valid v1 config
    fs.writeFileSync(cfgPath, '{ not valid json', 'utf8');
    await delay(120);
    const failRes = store.reloadIfChanged(true);
    assert.equal(failRes.reloaded, false);
    assert.ok(failRes.error);
    assert.equal(store.getVersion(), 1);
    assert.equal(router.route({ tier: 'high' }).groupId, 'heavy-high');

    // Inject inline secret -> must reject without leaking secret value
    const fakeSecret = 'sk-supersecretconfigleak999999';
    const badCfg = structuredClone(baseCfg) as { groups: Record<string, Record<string, unknown>> };
    badCfg.groups['heavy-high'].apiKey = fakeSecret;
    writeJson(cfgPath, badCfg);
    const secretRes = store.reloadIfChanged(true);
    assert.equal(secretRes.reloaded, false);
    assert.ok(secretRes.error);
    assert.equal(secretRes.error!.includes(fakeSecret), false);
    assert.equal(store.getVersion(), 1);
    assert.ok(errors.length >= 1);

    // Fix config with valid edit -> must reload to v2
    const goodCfg = structuredClone(baseCfg) as { tiers: { high: { groups: string[] } } };
    goodCfg.tiers.high.groups = ['heavy-medium', 'heavy-high'];
    writeJson(cfgPath, goodCfg);

    let waited = 0;
    while (store.getVersion() < 2 && waited < 1000) {
      await delay(30);
      waited += 30;
    }
    if (store.getVersion() < 2) {
      store.reloadIfChanged(true);
    }
    assert.equal(store.getVersion(), 2);
    assert.equal(router.route({ tier: 'high' }).groupId, 'heavy-medium');
  });

  it('rejects non-loopback allowEmptyApiKey and inline secret keys in validation', () => {
    const baseCfg = loadRoutingConfigFile(getDefaultRoutingConfigPath());
    const badRemote = structuredClone(baseCfg) as {
      groups: Record<string, Record<string, unknown>>;
    };
    badRemote.groups.remote = {
      provider: 'http-compat',
      baseUrl: 'https://api.example.com/v1',
      allowEmptyApiKey: true,
      models: ['m1'],
    };
    const res1 = validateRoutingConfig(badRemote);
    assert.equal(res1.ok, false);

    const badSecretKey = structuredClone(baseCfg) as {
      groups: Record<string, Record<string, unknown>>;
    };
    badSecretKey.groups['heavy-high'].token = 'not-allowed';
    const res2 = validateRoutingConfig(badSecretKey);
    assert.equal(res2.ok, false);
  });

  it('loads curated routing.preset.agy-claude.example.json and routes all 4 tiers cleanly', () => {
    const presetPath = path.resolve(import.meta.dirname, '..', 'config', 'routing.preset.agy-claude.example.json');
    const cfgStore = new RoutingConfigStore({ configPath: presetPath });
    const breaker = new GroupCircuitBreaker({ dbPath: ':memory:', policy: cfgStore.getConfig().breaker });
    const router = new DynamicRouter({ configStore: cfgStore, breaker });
    try {
      assert.equal(router.route({ tier: 'high' }).groupId, 'neon-coding');
      assert.equal(router.route({ tier: 'medium' }).groupId, 'orchestrator-neon');
      assert.equal(router.route({ tier: 'low' }).groupId, 'light-ops');
      assert.equal(router.route({ tier: 'fast' }).groupId, 'fast-triage');

      const enabledCfg = structuredClone(cfgStore.getConfig()) as {
        groups: Record<string, { disabled?: boolean; enabled?: boolean }>;
      };
      enabledCfg.groups['claude-opus'].disabled = false;
      enabledCfg.groups['claude-opus'].enabled = true;
      enabledCfg.groups['claude-sonnet'].disabled = false;
      enabledCfg.groups['claude-sonnet'].enabled = true;

      const tmpDir = makeTempDir();
      const tmpPath = path.join(tmpDir, 'routing.local.json');
      writeJson(tmpPath, enabledCfg);
      const enabledStore = new RoutingConfigStore({ configPath: tmpPath });
      const enabledBreaker = new GroupCircuitBreaker({ dbPath: ':memory:', policy: enabledStore.getConfig().breaker });
      const enabledRouter = new DynamicRouter({
        configStore: enabledStore,
        breaker: enabledBreaker,
      });
      try {
        assert.equal(
          enabledRouter.route({
            tier: 'high',
            preferredCapabilities: ['audit', 'verification', 'deep_reasoning'],
            excludeGroups: ['carbon-deep', 'orchestrator-carbon'],
          }).groupId,
          'claude-opus',
        );
      } finally {
        enabledBreaker.close();
        enabledStore.close();
      }
    } finally {
      breaker.close();
      cfgStore.close();
    }
  });
});
