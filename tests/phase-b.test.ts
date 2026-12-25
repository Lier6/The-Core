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
  validateRoutingConfig,
} from '../src/config/index.ts';
import { buildInsight, runSelfcheck } from '../src/diagnostics/index.ts';
import { inspectMemoryDriftReadOnly, MemoryStore } from '../src/memory/index.ts';
import { DynamicRouter } from '../src/router/index.ts';
import { USER_HOME_TOKEN } from '../src/safety/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'the-core.ts');
const EXAMPLE_CONFIG = getDefaultRoutingConfigPath();

function runCli(args: string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
    env: env ?? process.env,
  });
}

describe('Phase B — Neutral Routing, CLI JSON Contract + Breaker DB, Lifecycle & Compact Output', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'agy-v3-pb-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  // ---------------------------------------------------------------------------
  // Group 1: Neutral routing, zero sharedPrimaryTiers, disabled flags, claude/codex
  // ---------------------------------------------------------------------------
  it('eliminates sharedPrimaryTiers in default config and keeps claude/codex disabled scaffolds', () => {
    const emptyRoot = makeTempDir('agy-v3-pb-g1-');
    const emptySkills = makeTempDir('agy-v3-pb-g1-skills-');

    const insight = buildInsight({
      rootDir: emptyRoot,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [emptySkills],
    });
    assert.equal(insight.ok, true);
    assert.deepEqual(insight.routing.sharedPrimaryTiers, []);
    assert.equal(
      insight.insights.some((i) => i.code === 'INSIGHT-ROUTING-SHARED-PRIMARY'),
      false,
    );
    assert.ok(insight.routing.disabledGroups.includes('claude'));
    assert.ok(insight.routing.disabledGroups.includes('codex'));

    // Ensure claude/codex never affect default routing across all 4 tiers
    const store = new RoutingConfigStore({ configPath: EXAMPLE_CONFIG });
    try {
      const router = new DynamicRouter({ configStore: store });
      assert.equal(router.route({ tier: 'high' }).groupId, 'heavy-high');
      assert.equal(router.route({ tier: 'medium' }).groupId, 'heavy-medium');
      assert.equal(router.route({ tier: 'low' }).groupId, 'light-low');
      assert.equal(router.route({ tier: 'fast' }).groupId, 'fast-low');
      const status = router.getStatus();
      assert.equal(status.enabledGroups.includes('claude'), false);
      assert.equal(status.enabledGroups.includes('codex'), false);
    } finally {
      store.close();
    }
  });

  it('supports disabled: true at group, model object, disabledModels, and profile levels while keeping legacy configs valid', () => {
    const baseCfg = JSON.parse(fs.readFileSync(EXAMPLE_CONFIG, 'utf8')) as {
      schemaVersion: number;
      groups: Record<string, Record<string, unknown>>;
      tiers: Record<string, { groups: string[]; fallbackTiers: string[] }>;
      breaker: Record<string, number>;
    };

    // Group-level disabled + model-level disabled + profile-level disabled
    const custom = structuredClone(baseCfg);
    custom.groups['heavy-high'].disabled = true;
    custom.groups['heavy-medium'].models = [
      { id: 'heavy-medium', disabled: true, loadTier: 'heavy', reasoning: 'medium' },
      { id: 'heavy-low', loadTier: 'heavy', reasoning: 'low' },
    ];
    custom.groups['heavy-medium'].defaultModel = 'heavy-medium';
    custom.groups['heavy-medium'].profiles = {
      review: { model: 'heavy-low', loadTier: 'heavy', reasoning: 'low', disabled: true },
      edit: { model: 'heavy-low', loadTier: 'heavy', reasoning: 'low' },
    };
    custom.groups['light-low'].disabledModels = ['light-low'];

    const res = validateRoutingConfig(custom);
    assert.equal(res.ok, true);
    if (!res.ok) return;

    const dir = makeTempDir('agy-v3-pb-disabled-');
    const cfgPath = path.join(dir, 'routing.json');
    fs.writeFileSync(cfgPath, JSON.stringify(custom, null, 2), 'utf8');

    const store = new RoutingConfigStore({ configPath: cfgPath });
    try {
      const router = new DynamicRouter({ configStore: store });
      // heavy-high is disabled -> falls back to heavy-medium; heavy-medium model disabled -> picks heavy-low
      const high = router.route({ tier: 'high' });
      assert.equal(high.groupId, 'heavy-medium');
      assert.equal(high.modelId, 'heavy-low');

      // Profile "review" is disabled on heavy-medium -> skips heavy-medium and falls back to light-low
      // light-low has light-low disabled via disabledModels -> picks light-medium
      const medReview = router.route({ tier: 'medium', profile: 'review' });
      assert.equal(medReview.groupId, 'light-low');
      assert.equal(medReview.modelId, 'light-medium');

      const medEdit = router.route({ tier: 'medium', profile: 'edit' });
      assert.equal(medEdit.groupId, 'heavy-medium');
      assert.equal(medEdit.modelId, 'heavy-low');
    } finally {
      store.close();
    }

    // Legacy v3 shape (string-only models, enabled: true, no loadTier/reasoning/disabled) stays valid
    const legacy = {
      schemaVersion: 3,
      groups: {
        alpha: { provider: 'agy-cli', models: ['m1', 'm2'], defaultModel: 'm1', enabled: true },
        beta: { provider: 'agy-cli', models: ['m3'], defaultModel: 'm3', enabled: true },
      },
      tiers: {
        high: { groups: ['alpha', 'beta'], fallbackTiers: ['medium'] },
        medium: { groups: ['alpha', 'beta'], fallbackTiers: ['low'] },
        low: { groups: ['beta'], fallbackTiers: ['fast'] },
        fast: { groups: ['beta'], fallbackTiers: [] },
      },
      breaker: baseCfg.breaker,
    };
    const legacyValid = validateRoutingConfig(legacy);
    assert.equal(legacyValid.ok, true);

    // Validation errors redact <USER_HOME> paths
    const badPathCfg = structuredClone(baseCfg);
    badPathCfg.groups['heavy-high'].defaultModel = path.join(os.homedir(), 'missing-model');
    const badRes = validateRoutingConfig(badPathCfg);
    assert.equal(badRes.ok, false);
    if (!badRes.ok) {
      const joined = badRes.errors.join('\n');
      assert.equal(joined.toLowerCase().includes(os.homedir().toLowerCase()), false);
      assert.ok(joined.includes(USER_HOME_TOKEN));
    }
  });

  // ---------------------------------------------------------------------------
  // Group 2: cmdMemory redaction, top-level ok: true everywhere, route --breaker-db
  // ---------------------------------------------------------------------------
  it('redacts cmdMemory JSON outputs and emits top-level ok: true across CLI --json commands', () => {
    const root = makeTempDir('agy-v3-pb-json-');
    const skillsDir = makeTempDir('agy-v3-pb-skills-');
    fs.mkdirSync(path.join(skillsDir, 'demo-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(skillsDir, 'demo-skill', 'SKILL.md'),
      '---\nname: Demo Skill\ndescription: "Test skill"\n---\nDemo body.\n',
      'utf8',
    );
    const home = os.homedir();
    const memAdd = runCli([
      'memory',
      'add',
      '--root',
      root,
      '--title',
      'Home path redaction check',
      '--content',
      `Root cause: leaked path ${path.join(home, 'secret-proj', 'note.md')}.\nFix: redact all JSON branches.`,
      '--tags',
      'security,json',
      '--verified',
      '--json',
    ]);
    assert.equal(memAdd.status, 0);
    assert.equal(memAdd.stderr, '');
    assert.equal(memAdd.stdout.toLowerCase().includes(home.toLowerCase()), false);
    assert.ok(memAdd.stdout.includes(USER_HOME_TOKEN));
    const addJson = JSON.parse(memAdd.stdout) as { ok: boolean; saved: boolean; status: string };
    assert.equal(addJson.ok, true);
    assert.equal(addJson.saved, true);

    const memSearch = runCli(['memory', 'search', 'redaction', '--root', root, '--json']);
    assert.equal(memSearch.status, 0);
    assert.equal(memSearch.stdout.toLowerCase().includes(home.toLowerCase()), false);
    assert.ok(memSearch.stdout.includes(USER_HOME_TOKEN));
    const searchJson = JSON.parse(memSearch.stdout) as {
      ok: boolean;
      strategy: string;
      hits: Array<{ entry: { id: string } }>;
    };
    assert.equal(searchJson.ok, true);
    assert.ok(searchJson.hits.length >= 1);

    const memRebuild = runCli(['memory', 'rebuild', '--root', root, '--json']);
    assert.equal(memRebuild.status, 0);
    const rebuildJson = JSON.parse(memRebuild.stdout) as {
      ok: boolean;
      indexedCount: number;
      skippedFiles: string[];
    };
    assert.equal(rebuildJson.ok, true);
    assert.equal(rebuildJson.indexedCount, 1);

    // Memory error path (secret leak) also emits redacted JSON envelope
    const fakeSecret = 'sk-memsecretleakcheck1234567890abcd';
    const memLeak = runCli([
      'memory',
      'add',
      '--root',
      root,
      '--title',
      'Leak test',
      '--content',
      `Root cause: ${fakeSecret} at ${path.join(home, 'file.txt')}`,
      '--verified',
      '--json',
    ]);
    assert.equal(memLeak.status, 21);
    assert.equal(memLeak.stdout.includes(fakeSecret), false);
    assert.equal(memLeak.stdout.toLowerCase().includes(home.toLowerCase()), false);
    const leakJson = JSON.parse(memLeak.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(leakJson.ok, false);
    assert.equal(leakJson.error.code, 'SAFETY_BLOCKED');

    // route --json
    const routeRes = runCli(['route', 'high', '--config', EXAMPLE_CONFIG, '--json']);
    assert.equal(routeRes.status, 0);
    const routeJson = JSON.parse(routeRes.stdout) as {
      ok: boolean;
      effectiveTier: string;
      groupId: string;
      modelId: string;
      provider: string;
      breakerPersistence: { mode: string; degraded: boolean };
    };
    assert.equal(routeJson.ok, true);
    assert.equal(routeJson.effectiveTier, 'high');
    assert.equal(routeJson.groupId, 'heavy-high');
    assert.equal(routeJson.breakerPersistence.mode, 'memory');
    assert.equal(routeJson.breakerPersistence.degraded, false);

    // skills list --json (additive envelope preserving skills array)
    const listRes = runCli(['skills', 'list', '--root', skillsDir, '--json']);
    assert.equal(listRes.status, 0);
    const listJson = JSON.parse(listRes.stdout) as {
      ok: boolean;
      count: number;
      skills: Array<{ slug: string }>;
    };
    assert.equal(listJson.ok, true);
    assert.equal(listJson.count, 1);
    assert.equal(listJson.skills[0]?.slug, 'demo-skill');

    // skills debug-info --json (additive ok: true preserving all debug fields)
    const dbgRes = runCli(['skills', 'debug-info', '--root', skillsDir, '--json']);
    assert.equal(dbgRes.status, 0);
    const dbgJson = JSON.parse(dbgRes.stdout) as {
      ok: boolean;
      loadedCount: number;
      blockedCount: number;
      skills: Array<{ slug: string }>;
    };
    assert.equal(dbgJson.ok, true);
    assert.equal(dbgJson.loadedCount, 1);
    assert.equal(dbgJson.blockedCount, 0);
  });

  it('supports route --breaker-db persistence and degrades safely to in-memory on missing or corrupt DB', () => {
    const dir = makeTempDir('agy-v3-pb-cb-');
    const dbPath = path.join(dir, 'breaker.sqlite');
    const cfg = loadRoutingConfigFile(EXAMPLE_CONFIG);
    const cb = new GroupCircuitBreaker({ dbPath, policy: cfg.breaker });
    cb.recordQuotaExhausted('heavy-high', 'quota hit');
    cb.close();

    // Valid DB with OPEN heavy-high -> routes to fallback heavy-medium in sqlite mode
    const openRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--breaker-db',
      dbPath,
      '--json',
    ]);
    assert.equal(openRes.status, 0);
    const openJson = JSON.parse(openRes.stdout) as {
      ok: boolean;
      groupId: string;
      isFallback: boolean;
      breakerPersistence: { mode: string; degraded: boolean };
    };
    assert.equal(openJson.ok, true);
    assert.equal(openJson.groupId, 'heavy-medium');
    assert.equal(openJson.isFallback, true);
    assert.equal(openJson.breakerPersistence.mode, 'sqlite');
    assert.equal(openJson.breakerPersistence.degraded, false);

    // Missing DB file -> does NOT create file, degrades cleanly to in-memory
    const missingDb = path.join(dir, 'does-not-exist.sqlite');
    const missingRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--breaker-db',
      missingDb,
      '--json',
    ]);
    assert.equal(missingRes.status, 0);
    assert.equal(fs.existsSync(missingDb), false);
    const missingJson = JSON.parse(missingRes.stdout) as {
      ok: boolean;
      groupId: string;
      breakerPersistence: { mode: string; degraded: boolean; reason?: string };
    };
    assert.equal(missingJson.ok, true);
    assert.equal(missingJson.groupId, 'heavy-high');
    assert.equal(missingJson.breakerPersistence.mode, 'memory');
    assert.equal(missingJson.breakerPersistence.degraded, true);
    assert.ok(missingJson.breakerPersistence.reason);

    // Corrupt non-SQLite file -> does NOT crash, degrades cleanly to in-memory
    const corruptDb = path.join(dir, 'corrupt.sqlite');
    fs.writeFileSync(corruptDb, 'definitely not a sqlite database', 'utf8');
    const corruptRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--breaker-db',
      corruptDb,
      '--json',
    ]);
    assert.equal(corruptRes.status, 0);
    const corruptJson = JSON.parse(corruptRes.stdout) as {
      ok: boolean;
      breakerPersistence: { mode: string; degraded: boolean };
    };
    assert.equal(corruptJson.ok, true);
    assert.equal(corruptJson.breakerPersistence.mode, 'memory');
    assert.equal(corruptJson.breakerPersistence.degraded, true);

    // Sensitive path -> fail-closed exit 21
    const envDb = path.join(dir, '.env');
    const sensRes = runCli([
      'route',
      'high',
      '--config',
      EXAMPLE_CONFIG,
      '--breaker-db',
      envDb,
      '--json',
    ]);
    assert.equal(sensRes.status, 21);
    const sensJson = JSON.parse(sensRes.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(sensJson.ok, false);
    assert.equal(sensJson.error.code, 'SAFETY_BLOCKED');
  });

  // ---------------------------------------------------------------------------
  // Group 3: Lifecycle (archive/supersede) & bounded compact output
  // ---------------------------------------------------------------------------
  it('archives and supersedes lessons without hard-deleting Markdown, hides by default, shows in history, and avoids false drift', () => {
    const root = makeTempDir('agy-v3-pb-life-');
    const emptySkills = makeTempDir('agy-v3-pb-life-skills-');
    const store = new MemoryStore({ rootDir: root });
    try {
      const a = store.save({
        id: 'old-archived-lesson',
        title: 'Lifecycle archive target',
        content: 'Root cause: old pattern deprecated.\nFix: archive without deleting markdown.',
        tags: ['lifecycle', 'archive'],
        verified: true,
      });
      const b = store.save({
        id: 'old-superseded-lesson',
        title: 'Lifecycle supersede target',
        content: 'Root cause: superseded workaround.\nFix: point to newer lesson id.',
        tags: ['lifecycle', 'supersede'],
        verified: true,
      });
      const c = store.save({
        id: 'new-active-lesson',
        title: 'Lifecycle active replacement',
        content: 'Root cause: improved approach.\nFix: use canonical lifecycle status field.',
        tags: ['lifecycle', 'active'],
        verified: true,
      });
      assert.equal(a.saved && b.saved && c.saved, true);
    } finally {
      store.close();
    }

    const archRes = runCli(['learning', 'archive', 'old-archived-lesson', '--root', root, '--json']);
    assert.equal(archRes.status, 0);
    const archJson = JSON.parse(archRes.stdout) as {
      ok: boolean;
      status: string;
      previousStatus: string;
    };
    assert.equal(archJson.ok, true);
    assert.equal(archJson.status, 'archived');
    assert.equal(archJson.previousStatus, 'active');

    const supRes = runCli([
      'learning',
      'supersede',
      'old-superseded-lesson',
      '--by',
      'new-active-lesson',
      '--root',
      root,
      '--json',
    ]);
    assert.equal(supRes.status, 0);
    const supJson = JSON.parse(supRes.stdout) as {
      ok: boolean;
      status: string;
      supersededBy: string;
    };
    assert.equal(supJson.ok, true);
    assert.equal(supJson.status, 'superseded');
    assert.equal(supJson.supersededBy, 'new-active-lesson');

    // Never hard-deleted: all 3 Markdown files exist with updated frontmatter
    const archMd = path.join(root, 'data', 'memory', 'old-archived-lesson.md');
    const supMd = path.join(root, 'data', 'memory', 'old-superseded-lesson.md');
    assert.equal(fs.existsSync(archMd), true);
    assert.equal(fs.existsSync(supMd), true);
    assert.match(fs.readFileSync(archMd, 'utf8'), /status: "archived"/);
    assert.match(fs.readFileSync(supMd, 'utf8'), /status: "superseded"/);
    assert.match(fs.readFileSync(supMd, 'utf8'), /supersededBy: "new-active-lesson"/);

    // Default memory search hides archived & superseded
    const defaultSearch = runCli(['memory', 'search', 'lifecycle', '--root', root, '--json']);
    assert.equal(defaultSearch.status, 0);
    const defJson = JSON.parse(defaultSearch.stdout) as {
      ok: boolean;
      hits: Array<{ entry: { id: string } }>;
    };
    assert.equal(defJson.ok, true);
    assert.deepEqual(
      defJson.hits.map((h) => h.entry.id),
      ['new-active-lesson'],
    );

    // --include-archived and --include-history reveal all 3
    const histSearch1 = runCli([
      'memory',
      'search',
      'lifecycle',
      '--include-archived',
      '--root',
      root,
      '--json',
    ]);
    assert.equal(histSearch1.status, 0);
    const histJson1 = JSON.parse(histSearch1.stdout) as {
      hits: Array<{ entry: { id: string } }>;
    };
    assert.equal(histJson1.hits.length, 3);

    const histSearch2 = runCli([
      'memory',
      'search',
      'lifecycle',
      '--include-history',
      '--root',
      root,
      '--json',
    ]);
    assert.equal(histSearch2.status, 0);
    const histJson2 = JSON.parse(histSearch2.stdout) as {
      hits: Array<{ entry: { id: string } }>;
    };
    assert.equal(histJson2.hits.length, 3);

    // Zero false drift in sync --check, insight, and strict selfcheck
    const syncCheck = runCli(['learning', 'sync', '--check', '--root', root, '--json']);
    assert.equal(syncCheck.status, 0);
    const syncJson = JSON.parse(syncCheck.stdout) as { ok: boolean; inSync: boolean };
    assert.equal(syncJson.ok, true);
    assert.equal(syncJson.inSync, true);

    const drift = inspectMemoryDriftReadOnly({ rootDir: root });
    assert.equal(drift.inSync, true);
    assert.equal(drift.activeCount, 1);
    assert.equal(drift.archivedCount, 1);
    assert.equal(drift.supersededCount, 1);

    const insight = buildInsight({
      rootDir: root,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [emptySkills],
    });
    assert.equal(insight.memory.inSync, true);
    assert.equal(insight.memory.activeCount, 1);
    assert.equal(insight.memory.archivedCount, 1);
    assert.equal(insight.memory.supersededCount, 1);
    assert.equal(insight.insights.some((i) => i.code === 'INSIGHT-MEMORY-DRIFT'), false);

    const strictCheck = runSelfcheck({
      rootDir: root,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [emptySkills],
      strict: true,
    });
    assert.equal(strictCheck.ok, true);
  });

  it('bounds memory search and handoff output with --compact/--max-chars (Option B content budget) without ever wiping hits or breaking JSON', () => {
    const tempRoot = makeTempDir('agy-v3-pb-compact-root-');
    const skillsDir = makeTempDir('agy-v3-pb-compact-skills-');
    const sampleSkillDir = path.join(skillsDir, 'demo-skill');
    fs.mkdirSync(sampleSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(sampleSkillDir, 'SKILL.md'),
      ['---', 'name: demo-skill', 'description: Offline demo skill for handoff test', '---', '', 'Skill body'].join('\n'),
      'utf8',
    );

    const store = new MemoryStore({ rootDir: tempRoot });
    try {
      const save1 = store.save({
        id: 'optb-hit-1',
        title: 'Cloudflare worker compact budget primary lesson with enough detail to exceed small budgets cleanly',
        content: `Primary lesson content referencing ${os.homedir()} and ${'alpha '.repeat(45)}end.`,
        tags: ['cloudflare', 'compact'],
        verified: true,
      });
      const save2 = store.save({
        id: 'optb-hit-2',
        title: 'Cloudflare secondary lesson for omitted hits verification with long descriptive title text',
        content: `Secondary lesson content referencing ${os.homedir()} and ${'beta '.repeat(50)}end.`,
        tags: ['cloudflare', 'secondary'],
        verified: true,
      });
      assert.equal(save1.saved, true);
      assert.equal(save2.saved, true);
    } finally {
      store.close();
    }

    for (const budget of [120, 250]) {
      const memRes = runCli([
        'memory',
        'search',
        'cloudflare',
        '--root',
        tempRoot,
        '--compact',
        '--max-chars',
        String(budget),
        '--json',
      ]);
      assert.equal(memRes.status, 0);
      assert.ok(!memRes.stdout.includes(os.homedir()), 'USER_HOME must be redacted in memory search output');
      const memJson = JSON.parse(memRes.stdout) as {
        ok: boolean;
        query: string;
        compact: boolean;
        maxChars: number;
        truncated: boolean;
        totalHits: number;
        shownHits: number;
        omittedHits: number;
        hits: Array<{ entry: { id: string; content: string } }>;
      };
      assert.equal(memJson.ok, true);
      assert.equal(memJson.query, 'cloudflare');
      assert.equal(memJson.compact, true);
      assert.equal(memJson.maxChars, budget);
      assert.equal(memJson.truncated, true);
      assert.equal(memJson.totalHits, 2);
      assert.ok(memJson.hits.length >= 1, `Expected at least 1 hit kept for maxChars=${budget}`);
      assert.equal(memJson.shownHits, memJson.hits.length);
      assert.equal(memJson.omittedHits, memJson.totalHits - memJson.shownHits);
      const totalContentLen = memJson.hits.reduce((sum, h) => sum + h.entry.content.length, 0);
      assert.ok(totalContentLen <= budget, `Expected content budget <= ${budget}, got ${totalContentLen}`);
      assert.ok(memJson.hits[0].entry.content.length > 0);
      assert.ok(memJson.hits[0].entry.content.includes(USER_HOME_TOKEN));

      const hJsonRes = runCli([
        'handoff',
        '--root',
        tempRoot,
        '--skills-root',
        skillsDir,
        '--query',
        'cloudflare',
        '--max-chars',
        String(budget),
        '--json',
      ]);
      assert.equal(hJsonRes.status, 0);
      assert.ok(!hJsonRes.stdout.includes(os.homedir()), 'USER_HOME must be redacted in handoff output');
      const hJson = JSON.parse(hJsonRes.stdout) as {
        ok: boolean;
        compact: boolean;
        maxChars: number;
        truncated: boolean;
        omittedHits: number;
        compactText: string;
        memory: { hits: Array<{ id: string; title: string }>; omittedHits: number };
        skills: { loadedCount: number; loaded: Array<{ slug: string }> };
      };
      assert.equal(hJson.ok, true);
      assert.equal(hJson.compact, true);
      assert.equal(hJson.maxChars, budget);
      assert.equal(hJson.truncated, true);
      assert.ok(hJson.compactText.length > 0 && hJson.compactText.length <= budget);
      assert.ok(hJson.memory.hits.length >= 1, `Expected non-empty memory.hits for maxChars=${budget}`);
      assert.equal(hJson.omittedHits, hJson.memory.omittedHits);
      assert.equal(hJson.omittedHits, 2 - hJson.memory.hits.length);
      assert.equal(hJson.skills.loadedCount, 1);
      assert.equal(hJson.skills.loaded.length, 1);

      const hTextRes = runCli([
        'handoff',
        '--root',
        tempRoot,
        '--skills-root',
        skillsDir,
        '--query',
        'cloudflare',
        '--max-chars',
        String(budget),
      ]);
      assert.equal(hTextRes.status, 0);
      assert.ok(hTextRes.stdout.trimEnd().length <= budget);
      assert.equal(hJson.compactText, hTextRes.stdout.trimEnd());
    }
  });
});
