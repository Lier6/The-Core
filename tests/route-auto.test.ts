import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GroupCircuitBreaker } from '../src/circuit-breaker/index.ts';
import { classifyPromptForTier, DynamicRouter, planLoadDecomposition } from '../src/router/index.ts';
import { RoutingConfigStore } from '../src/config/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'bin', 'the-core.ts');
const EXAMPLE_CONFIG = path.join(REPO_ROOT, 'config', 'routing.example.json');

function runCli(args: string[], input?: string) {
  return spawnSync(process.execPath, [CLI_ENTRY, ...args], {
    cwd: REPO_ROOT,
    input,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

test('classifyPromptForTier classifies EN and VI prompts deterministically across tiers', () => {
  const fastEn = classifyPromptForTier('hello, ping status');
  assert.equal(fastEn.recommendedTier, 'fast');
  assert.equal(fastEn.taskKind, 'simple_qa');
  assert.ok(fastEn.signals.includes('cap:short_simple'));

  const fastVi = classifyPromptForTier('chào bạn, sửa lỗi chính tả');
  assert.equal(fastVi.recommendedTier, 'fast');

  const low = classifyPromptForTier(
    'Please update the helper function in src/util.ts and export the new type definition.',
  );
  assert.ok(
    low.recommendedTier === 'low' || low.recommendedTier === 'medium',
    `expected low or medium, got ${low.recommendedTier} (score=${low.score})`,
  );
  assert.ok(low.dimensions.codePresence > 0);

  const medium = classifyPromptForTier(
    'Step 1: Add a SQLite index and JSON schema check. Step 2: Update the router API and write tests in tests/router.test.ts without breaking existing callers.',
  );
  assert.ok(
    medium.recommendedTier === 'medium' || medium.recommendedTier === 'high',
    `expected medium or high, got ${medium.recommendedTier} (score=${medium.score})`,
  );
  assert.ok(medium.dimensions.multiStepPatterns > 0);

  const highEn = classifyPromptForTier(
    'Audit the distributed architecture trade-offs for a fail-closed security migration against prompt injection.',
  );
  assert.equal(highEn.recommendedTier, 'high');
  assert.equal(highEn.taskKind, 'reasoning_arch');
  assert.ok(highEn.signals.includes('floor:reasoning_markers'));

  const highVi = classifyPromptForTier(
    'Thiết kế kiến trúc bảo mật liên-repo và phân tích sâu các đánh đổi khi tái cấu trúc router.',
  );
  assert.equal(highVi.recommendedTier, 'high');
  assert.equal(highVi.taskKind, 'reasoning_arch');
  assert.ok(highVi.signals.includes('floor:reasoning_markers'));
});

test('classifyPromptForTier and CLI never leak secrets or raw prompt text', () => {
  const secretToken = 'sk-test-secret-1234567890abcdef';
  const prompt = `Audit security architecture for token ${secretToken} with fail-closed design.`;
  const cls = classifyPromptForTier(prompt);

  assert.equal(cls.recommendedTier, 'high');
  assert.ok(!cls.reason.includes(secretToken));
  assert.ok(!cls.signals.some((s) => s.includes(secretToken)));

  const res = runCli(
    ['route', 'auto', '--stdin', '--config', EXAMPLE_CONFIG, '--json'],
    prompt,
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.ok(!res.stdout.includes(secretToken));
  const payload = JSON.parse(res.stdout) as {
    ok: boolean;
    mode: string;
    classification: { recommendedTier: string; signals: string[]; reason: string };
    effectiveTier: string;
    groupId: string;
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.mode, 'auto');
  assert.equal(payload.classification.recommendedTier, 'high');
  assert.equal(payload.effectiveTier, 'high');
  assert.equal(payload.groupId, 'heavy-high');
});

test('CLI route auto supports --prompt, --stdin, --exclude-groups, and text mode', () => {
  const byPrompt = runCli([
    'route',
    'auto',
    '--prompt',
    'hello ping',
    '--config',
    EXAMPLE_CONFIG,
    '--json',
  ]);
  assert.equal(byPrompt.status, 0, byPrompt.stderr || byPrompt.stdout);
  const p1 = JSON.parse(byPrompt.stdout) as {
    ok: boolean;
    mode: string;
    classification: { recommendedTier: string };
    effectiveTier: string;
    groupId: string;
  };
  assert.equal(p1.ok, true);
  assert.equal(p1.mode, 'auto');
  assert.equal(p1.classification.recommendedTier, 'fast');
  assert.equal(p1.groupId, 'fast-low');

  const excluded = runCli(
    [
      'route',
      'auto',
      '--stdin',
      '--config',
      EXAMPLE_CONFIG,
      '--exclude-groups',
      'heavy-high',
      '--json',
    ],
    'Audit security architecture trade-offs and concurrency race condition.',
  );
  assert.equal(excluded.status, 0, excluded.stderr || excluded.stdout);
  const p2 = JSON.parse(excluded.stdout) as {
    ok: boolean;
    groupId: string;
    excludedGroups: string[];
    classification: { recommendedTier: string };
  };
  assert.equal(p2.ok, true);
  assert.equal(p2.classification.recommendedTier, 'high');
  assert.notEqual(p2.groupId, 'heavy-high');
  assert.deepEqual(p2.excludedGroups, ['heavy-high']);

  const textRes = runCli(
    ['route', 'auto', '--stdin', '--config', EXAMPLE_CONFIG],
    'hello ping',
  );
  assert.equal(textRes.status, 0, textRes.stderr || textRes.stdout);
  assert.match(textRes.stdout, /^auto=true recommendedTier=fast /m);
  assert.match(textRes.stdout, /^tier=fast group=fast-low /m);
});

test('CLI route auto fails closed on invalid usage', () => {
  const missing = runCli(['route', 'auto', '--config', EXAMPLE_CONFIG, '--json']);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).error.code, 'INVALID_USAGE');

  const both = runCli(
    ['route', 'auto', '--prompt', 'hello', '--stdin', '--config', EXAMPLE_CONFIG, '--json'],
    'hello',
  );
  assert.equal(both.status, 1);
  assert.equal(JSON.parse(both.stdout).error.code, 'INVALID_USAGE');

  const emptyStdin = runCli(
    ['route', 'auto', '--stdin', '--config', EXAMPLE_CONFIG, '--json'],
    '   \n\t  ',
  );
  assert.equal(emptyStdin.status, 1);
  assert.equal(JSON.parse(emptyStdin.stdout).error.code, 'INVALID_USAGE');
});

test('classifyPromptForTier handles VI slash commands, simpleIndicators suppression, and image attachments', () => {
  const slashFeature = classifyPromptForTier('thêm lệnh /usage để xem limit và usage theo project');
  assert.ok(
    slashFeature.recommendedTier === 'medium' || slashFeature.recommendedTier === 'high',
    `expected medium or high, got ${slashFeature.recommendedTier} (score=${slashFeature.score})`,
  );
  assert.ok(slashFeature.signals.includes('floor:code_implementation'));

  const multiStepWithSimpleWord = classifyPromptForTier(
    'ok triển khai /usage check status quota sqlite và viết test',
  );
  assert.equal(multiStepWithSimpleWord.dimensions.simpleIndicators, 0);
  assert.ok(
    multiStepWithSimpleWord.recommendedTier === 'medium' ||
      multiStepWithSimpleWord.recommendedTier === 'high',
    `expected medium or high, got ${multiStepWithSimpleWord.recommendedTier} (score=${multiStepWithSimpleWord.score})`,
  );

  const imagePrompt = classifyPromptForTier('Hãy xem và phân tích hình ảnh đính kèm.');
  assert.ok(
    imagePrompt.recommendedTier !== 'fast',
    `expected low or higher for image attachment, got ${imagePrompt.recommendedTier}`,
  );
  assert.ok(imagePrompt.signals.includes('floor:image_attachment'));
});

test('classifyPromptForTier bumps Vietnamese detailed planning prompts to medium+', () => {
  const planPrompt = classifyPromptForTier('Làm kế hoạch chi tiết các bước để tạo hệ thống tự động hóa');
  assert.ok(
    planPrompt.recommendedTier === 'medium' || planPrompt.recommendedTier === 'high',
    `expected medium or high, got ${planPrompt.recommendedTier} (score=${planPrompt.score})`,
  );
  assert.ok(planPrompt.dimensions.multiStepPatterns > 0);
  assert.ok(
    planPrompt.signals.includes('floor:detailed_plan') ||
      planPrompt.signals.includes('floor:reasoning_markers') ||
      planPrompt.signals.includes('floor:code_implementation'),
  );

  assert.equal(classifyPromptForTier('xin chào').recommendedTier, 'fast');
  assert.equal(classifyPromptForTier('status').recommendedTier, 'fast');
});

test('classifyPromptForTier & planLoadDecomposition handle cross-repo VI/unaccented VI orchestration and phased splitting', () => {
  const crossRepoVi = classifyPromptForTier(
    'rà lại 4 repo liên quan tới core và Assistant, thêm description, tối ưu ui, ux, slash (/) khi tương tác trong discord. Tối ưu quy trình phân bậc tải, tối ưu quy trình chọn model, tối ưu quy trình chia bậc tải',
  );
  assert.equal(crossRepoVi.recommendedTier, 'high');
  assert.equal(crossRepoVi.loadLevel, 'NANG');
  assert.equal(crossRepoVi.category, 'architecture_orchestration');
  assert.ok(crossRepoVi.dimensions.scopeBreadth > 0);

  const unaccentedVi = classifyPromptForTier(
    'ra lai 4 repo va toi uu quy trinh phan bac tai, chon model, chia bac tai',
  );
  assert.equal(unaccentedVi.recommendedTier, 'high');
  assert.equal(unaccentedVi.loadLevel, 'NANG');

  const splitPlan = planLoadDecomposition(
    'rà lại 4 repo liên quan tới core và Assistant, tối ưu quy trình phân bậc tải và chia bậc tải',
    crossRepoVi,
  );
  assert.equal(splitPlan.shouldDecompose, true);
  assert.equal(splitPlan.strategy, 'recon_plan_implement');
  assert.equal(splitPlan.coordinatorTier, 'high');
  assert.equal(splitPlan.workerTier, 'medium');
  assert.equal(splitPlan.phases.length, 3);
  assert.equal(splitPlan.phases[0]?.tier, 'fast');
  assert.equal(splitPlan.phases[1]?.tier, 'high');
  assert.equal(splitPlan.phases[2]?.tier, 'medium');

  const targetedEdit = classifyPromptForTier('thêm description vào package.json');
  assert.equal(targetedEdit.recommendedTier, 'low');
  assert.equal(targetedEdit.loadLevel, 'NHE');
  const singlePlan = planLoadDecomposition('thêm description vào package.json', targetedEdit);
  assert.equal(singlePlan.shouldDecompose, false);
  assert.equal(singlePlan.strategy, 'single_pass');

  const decomposeCli = runCli(
    ['route', 'decompose', '--stdin', '--json'],
    'Thiết kế kiến trúc router mới cho token sk-secret-xyz987654321 và viết test trong tests/router.test.ts',
  );
  assert.equal(decomposeCli.status, 0, decomposeCli.stderr || decomposeCli.stdout);
  assert.ok(!decomposeCli.stdout.includes('sk-secret-xyz987654321'));
  const decPayload = JSON.parse(decomposeCli.stdout) as {
    ok: boolean;
    mode: string;
    decomposition: { shouldDecompose: boolean; strategy: string; workerTier: string };
  };
  assert.equal(decPayload.ok, true);
  assert.equal(decPayload.mode, 'decompose');
  assert.equal(decPayload.decomposition.shouldDecompose, true);
});

test('DynamicRouter supports intra-group model failover, capability filtering, and fallbackCandidates chain', () => {
  const store = new RoutingConfigStore({ configPath: EXAMPLE_CONFIG });
  try {
    const router = new DynamicRouter({ configStore: store });

    // 1. Primary route includes ordered fallbackCandidates starting with secondary model in same group
    const primaryHigh = router.route({ tier: 'high' });
    assert.equal(primaryHigh.groupId, 'heavy-high');
    assert.equal(primaryHigh.modelId, 'heavy-high');
    assert.ok(Array.isArray(primaryHigh.fallbackCandidates));
    assert.equal(primaryHigh.fallbackCandidates![0]?.groupId, 'heavy-high');
    assert.equal(primaryHigh.fallbackCandidates![0]?.modelId, 'heavy-medium');

    // 2. Intra-group failover when primary model is excluded (e.g. Neon bucket exhausted -> Carbon in same group)
    const modelFailover = router.route({
      tier: 'high',
      excludeModels: ['heavy-high'],
    });
    assert.equal(modelFailover.groupId, 'heavy-high');
    assert.equal(modelFailover.modelId, 'heavy-medium');
    assert.equal(modelFailover.isModelFallback, true);
    assert.equal(modelFailover.isCrossTierFallback, false);

    // 3. Capability filtering: fast tier with requiredCapabilities=['code'] prefers code-capable light-low over text-only fast-low
    const codeCapFast = router.route({
      tier: 'fast',
      requiredCapabilities: ['code'],
    });
    assert.equal(codeCapFast.groupId, 'light-low');
    assert.equal(codeCapFast.capabilityMatched, true);
  } finally {
    store.close();
  }
});

test('Regression: breaker probe preservation, dryRun, capabilityMode, undeclared capabilities, preferredModel/provider, and EN "them"', () => {
  // 1. English "them" must not false-trigger imperativeVerbs
  const enThem = classifyPromptForTier('what are them');
  assert.equal(enThem.dimensions.imperativeVerbs, 0);
  assert.equal(enThem.recommendedTier, 'fast');
  const viThem = classifyPromptForTier('them lenh kiem tra quota');
  assert.ok(viThem.dimensions.imperativeVerbs > 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-router-reg-'));
  const customConfigPath = path.join(tmpDir, 'routing.json');
  fs.writeFileSync(
    customConfigPath,
    JSON.stringify({
      schemaVersion: 3,
      groups: {
        'grp-a': {
          provider: 'prov-a',
          models: ['model-a1'],
          defaultModel: 'model-a1',
          priority: 1,
          enabled: true,
        },
        'grp-b': {
          provider: 'prov-b',
          models: ['model-b1', 'model-b2'],
          defaultModel: 'model-b1',
          priority: 2,
          capabilities: ['code', 'reasoning'],
          enabled: true,
        },
        'grp-extra': {
          provider: 'prov-extra',
          models: ['model-extra-1'],
          defaultModel: 'model-extra-1',
          priority: 5,
          capabilities: ['reasoning', 'code'],
          enabled: true,
        },
      },
      tiers: {
        high: { groups: ['grp-a'], fallbackTiers: ['medium'] },
        medium: { groups: ['grp-b'], fallbackTiers: [] },
        low: { groups: ['grp-b'], fallbackTiers: [] },
        fast: { groups: ['grp-extra'], fallbackTiers: [] },
      },
      breaker: {
        rateLimitThreshold: 1,
        rateLimitCooldownMs: 1000,
        rateLimitMaxCooldownMs: 4000,
        quotaCooldownMs: 5000,
        halfOpenMaxProbes: 1,
      },
    }),
  );

  const store = new RoutingConfigStore({ configPath: customConfigPath });
  let now = 10_000;
  const breaker = new GroupCircuitBreaker({
    policy: store.getConfig().breaker,
    nowFn: () => now,
  });

  try {
    const router = new DynamicRouter({ configStore: store, breaker });

    // 2. Non-winner HALF_OPEN probe must NOT be consumed when primary group wins
    breaker.recordQuotaExhausted('grp-b', 'quota hit', 1000);
    now += 1500; // grp-b cooldown elapsed -> eligible for HALF_OPEN probe
    assert.equal(breaker.getState('grp-b').state, 'HALF_OPEN');

    for (let i = 0; i < 3; i++) {
      const r = router.route({ tier: 'high' });
      assert.equal(r.groupId, 'grp-a');
      assert.equal(r.isProbe, false);
    }
    assert.equal(breaker.getState('grp-b').probeInFlight, false);
    assert.equal(breaker.peekCanExecute('grp-b').allowed, true);

    // 3. dryRun must NOT consume winner HALF_OPEN probe
    breaker.recordQuotaExhausted('grp-a', 'quota hit', 1000);
    now += 1500;
    const preview = router.route({ tier: 'high', dryRun: true });
    assert.equal(preview.groupId, 'grp-a');
    assert.equal(preview.isProbe, true);
    const actualProbe = breaker.canExecute('grp-a');
    assert.equal(actualProbe.allowed, true);
    assert.equal(actualProbe.state, 'HALF_OPEN');
    breaker.recordSuccess('grp-a');

    // 4. Undeclared capabilities do NOT match; tier_first vs capability_first across tiers
    const tierFirst = router.route({
      tier: 'high',
      requiredCapabilities: ['reasoning'],
      capabilityMode: 'tier_first',
    });
    assert.equal(tierFirst.groupId, 'grp-a');
    assert.equal(tierFirst.capabilityMatched, false);

    const capFirst = router.route({
      tier: 'high',
      requiredCapabilities: ['reasoning'],
      capabilityMode: 'capability_first',
    });
    assert.equal(capFirst.groupId, 'grp-b');
    assert.equal(capFirst.capabilityMatched, true);
    assert.equal(capFirst.isProbe, true);
    breaker.recordSuccess('grp-b');

    // 5. preferredModel boosts group containing it; preferredProvider finds groups outside tierChain
    const byModel = router.route({ tier: 'high', preferredModel: 'model-b2' });
    assert.equal(byModel.groupId, 'grp-b');
    assert.equal(byModel.modelId, 'model-b2');

    const byProvider = router.route({ tier: 'high', preferredProvider: 'prov-extra' });
    assert.equal(byProvider.groupId, 'grp-extra');
    assert.equal(byProvider.provider, 'prov-extra');
    assert.equal(byProvider.isCrossTierFallback, true);

    // 6. CLI route auto does NOT auto-infer capabilities under tier_first, DOES under capability_first
    const cliTierFirst = runCli(
      ['route', 'auto', '--prompt', 'Audit security architecture trade-offs', '--config', customConfigPath, '--json'],
    );
    assert.equal(cliTierFirst.status, 0, cliTierFirst.stderr || cliTierFirst.stdout);
    const parsedTf = JSON.parse(cliTierFirst.stdout) as { groupId: string; capabilityMatched?: boolean };
    assert.equal(parsedTf.groupId, 'grp-a');
    assert.equal(parsedTf.capabilityMatched, undefined);

    const cliCapFirst = runCli(
      [
        'route',
        'auto',
        '--prompt',
        'Audit security architecture trade-offs',
        '--config',
        customConfigPath,
        '--capability-mode',
        'capability_first',
        '--json',
      ],
    );
    assert.equal(cliCapFirst.status, 0, cliCapFirst.stderr || cliCapFirst.stdout);
    const parsedCf = JSON.parse(cliCapFirst.stdout) as { groupId: string; capabilityMatched?: boolean };
    assert.equal(parsedCf.groupId, 'grp-b');
    assert.equal(parsedCf.capabilityMatched, true);

    // 7. CLI --dry-run preserves HALF_OPEN probe in sqlite breaker DB
    const dbFile = path.join(tmpDir, 'breaker.sqlite');
    const fileBreaker = new GroupCircuitBreaker({ dbPath: dbFile, policy: store.getConfig().breaker });
    fileBreaker.recordQuotaExhausted('grp-a', 'hit', 1);
    fileBreaker.close();

    const dryCli = runCli(
      ['route', 'high', '--config', customConfigPath, '--breaker-db', dbFile, '--dry-run', '--json'],
    );
    assert.equal(dryCli.status, 0, dryCli.stderr || dryCli.stdout);
    assert.equal(JSON.parse(dryCli.stdout).groupId, 'grp-a');
  } finally {
    breaker.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('2D Workload-Role routing, ops_diagnostic check, failover dedup, and clean decomposition notes', () => {
  // 1. "check lại hệ thống" must classify as ops_diagnostic / low with score > 0
  const opsVi = classifyPromptForTier('check lại hệ thống');
  assert.equal(opsVi.recommendedTier, 'low');
  assert.equal(opsVi.category, 'ops_diagnostic');
  assert.equal(opsVi.workloadRole, 'ops_diagnostic');
  assert.ok(opsVi.score > 0, `expected score > 0, got ${opsVi.score}`);
  assert.ok(opsVi.signals.includes('floor:ops_diagnostic'));
  assert.deepEqual(opsVi.preferredCapabilities, ['ops', 'code']);

  const opsEn = classifyPromptForTier('health check server logs');
  assert.equal(opsEn.workloadRole, 'ops_diagnostic');
  assert.ok(opsEn.score > 0);

  // Bare status ping remains fast_triage
  const ping = classifyPromptForTier('hello, ping status');
  assert.equal(ping.recommendedTier, 'fast');
  assert.equal(ping.category, 'quick_lookup');
  assert.equal(ping.workloadRole, 'fast_triage');

  // 2. Single-pass quotaOptimizationNote backticks category (no broken _quick_lookup_ italics)
  const singlePlan = planLoadDecomposition('hello, ping status', ping);
  assert.equal(singlePlan.shouldDecompose, false);
  assert.ok(singlePlan.quotaOptimizationNote.includes('`quick_lookup`'));
  assert.equal(/orca|hermes/i.test(singlePlan.quotaOptimizationNote), false);

  // Multi-phase plan exposes coordinatorCapabilities/workerCapabilities without Orca/Hermes strings
  const archPrompt = 'Thiết kế kiến trúc bảo mật và sửa lỗi trong src/router.ts với tests/router.test.ts';
  const archCls = classifyPromptForTier(archPrompt);
  const archPlan = planLoadDecomposition(archPrompt, archCls);
  assert.equal(archPlan.shouldDecompose, true);
  assert.ok(archPlan.coordinatorCapabilities?.includes('architecture'));
  assert.ok(archPlan.workerCapabilities?.includes('code'));
  assert.equal(/orca|hermes/i.test(archPlan.quotaOptimizationNote), false);

  // 3. Failover candidates deduplicate identical (provider, modelId) across groups
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-dedup-'));
  const dedupConfig = path.join(tmpDir, 'routing.json');
  fs.writeFileSync(
    dedupConfig,
    JSON.stringify({
      schemaVersion: 3,
      groups: {
        'fast-a': {
          provider: 'agy-cli',
          models: ['shared-low', 'backup-fast'],
          defaultModel: 'shared-low',
          enabled: true,
        },
        'light-b': {
          provider: 'agy-cli',
          models: ['shared-low', 'light-med'],
          defaultModel: 'shared-low',
          enabled: true,
        },
      },
      tiers: {
        high: { groups: ['light-b'], fallbackTiers: [] },
        medium: { groups: ['light-b'], fallbackTiers: [] },
        low: { groups: ['light-b', 'fast-a'], fallbackTiers: ['fast'] },
        fast: { groups: ['fast-a', 'light-b'], fallbackTiers: ['low'] },
      },
      breaker: {
        rateLimitThreshold: 2,
        rateLimitCooldownMs: 30000,
        rateLimitMaxCooldownMs: 180000,
        quotaCooldownMs: 3600000,
        halfOpenMaxProbes: 1,
      },
    }),
  );
  const dedupStore = new RoutingConfigStore({ configPath: dedupConfig });
  try {
    const dedupRouter = new DynamicRouter({ configStore: dedupStore });
    const fastRoute = dedupRouter.route({ tier: 'fast' });
    assert.equal(fastRoute.modelId, 'shared-low');
    const dupes = (fastRoute.fallbackCandidates ?? []).filter(
      (c) => c.provider === 'agy-cli' && c.modelId === 'shared-low',
    );
    assert.equal(dupes.length, 0, 'fallbackCandidates must not repeat primary provider::modelId');
    assert.ok(fastRoute.fallbackCandidates!.some((c) => c.modelId === 'backup-fast'));
    assert.ok(fastRoute.fallbackCandidates!.some((c) => c.modelId === 'light-med'));
  } finally {
    dedupStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 4. Specialty config routes: agentic-coder > system-architect (Neon > Carbon), native orchestrators, and claude-opus via profiles[tier]
  const specialtyConfigPath = path.join(REPO_ROOT, 'config', 'routing.specialty.example.json');
  const specialtyStore = new RoutingConfigStore({ configPath: specialtyConfigPath });
  try {
    const specialtyRouter = new DynamicRouter({ configStore: specialtyStore });

    // fast / fast_triage -> fast-triage
    const fastCls = classifyPromptForTier('hello, ping status');
    assert.equal(fastCls.recommendedTier, 'fast');
    assert.equal(fastCls.workloadRole, 'fast_triage');
    assert.equal(
      specialtyRouter.route({ tier: fastCls.recommendedTier, preferredCapabilities: fastCls.preferredCapabilities }).groupId,
      'fast-triage',
    );

    // low / ops_diagnostic -> light-ops
    const opsCls = classifyPromptForTier('check lại hệ thống');
    assert.equal(opsCls.recommendedTier, 'low');
    assert.equal(opsCls.workloadRole, 'ops_diagnostic');
    assert.equal(
      specialtyRouter.route({ tier: opsCls.recommendedTier, preferredCapabilities: opsCls.preferredCapabilities }).groupId,
      'light-ops',
    );

    // medium / agentic_coding -> orchestrator-coder
    const medCls = classifyPromptForTier('Thêm lệnh /usage với SQLite WAL và viết test cho router');
    assert.equal(medCls.recommendedTier, 'medium');
    assert.equal(medCls.workloadRole, 'agentic_coding');
    const medRoute = specialtyRouter.route({
      tier: medCls.recommendedTier,
      preferredCapabilities: medCls.preferredCapabilities,
    });
    assert.equal(medRoute.groupId, 'orchestrator-coder');
    assert.equal(medRoute.modelId, 'orchestrator-coder');

    // high single-repo / deep_architect -> agentic-coder (Neon > Carbon)
    const singleArchCls = classifyPromptForTier('Thiết kế kiến trúc cho module router mới');
    assert.equal(singleArchCls.recommendedTier, 'high');
    assert.equal(singleArchCls.workloadRole, 'deep_architect');
    const singleArchRoute = specialtyRouter.route({
      tier: singleArchCls.recommendedTier,
      preferredCapabilities: singleArchCls.preferredCapabilities,
    });
    assert.equal(singleArchRoute.groupId, 'agentic-coder');
    assert.equal(singleArchRoute.modelId, 'agentic-coder-high');

    // high security audit / deep_audit -> system-architect (Carbon)
    const auditCls = classifyPromptForTier('Audit bảo mật và tìm lỗ hổng race condition trong router');
    assert.equal(auditCls.recommendedTier, 'high');
    assert.equal(auditCls.workloadRole, 'deep_audit');
    const auditRoute = specialtyRouter.route({
      tier: auditCls.recommendedTier,
      preferredCapabilities: auditCls.preferredCapabilities,
    });
    assert.equal(auditRoute.groupId, 'system-architect');
    assert.equal(auditRoute.modelId, 'system-architect-high');

    // high read-only system-wide / system_architect -> system-architect (Carbon)
    const sysArchCls = classifyPromptForTier('Thiết kế kiến trúc toàn hệ thống cho 4 repo liên quan core và Assistant');
    assert.equal(sysArchCls.recommendedTier, 'high');
    assert.equal(sysArchCls.workloadRole, 'system_architect');
    const sysArchRoute = specialtyRouter.route({
      tier: sysArchCls.recommendedTier,
      preferredCapabilities: sysArchCls.preferredCapabilities,
    });
    assert.equal(sysArchRoute.groupId, 'system-architect');
    assert.equal(sysArchRoute.modelId, 'system-architect-high');

    // high mutating system-wide / system_architect -> orchestrator-system (Orchestrator Carbon)
    const sysImplCls = classifyPromptForTier(
      'Rà lại 4 repo liên quan core và Assistant, tái cấu trúc toàn bộ hệ thống và triển khai',
    );
    assert.equal(sysImplCls.recommendedTier, 'high');
    assert.equal(sysImplCls.workloadRole, 'system_architect');
    assert.ok(sysImplCls.preferredCapabilities.includes('orchestrator_system'));
    const sysImplRoute = specialtyRouter.route({
      tier: sysImplCls.recommendedTier,
      preferredCapabilities: sysImplCls.preferredCapabilities,
    });
    assert.equal(sysImplRoute.groupId, 'orchestrator-system');
    assert.equal(sysImplRoute.modelId, 'orchestrator-system');

    // Enabling claude-opus with preferredProvider routes via profiles[tier]
    const rawSpecialty = JSON.parse(fs.readFileSync(specialtyConfigPath, 'utf8')) as {
      groups: Record<string, { disabled?: boolean }>;
    };
    rawSpecialty.groups['claude-opus']!.disabled = false;
    const tmpSpecDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-spec-claude-'));
    const tmpSpecPath = path.join(tmpSpecDir, 'routing.json');
    fs.writeFileSync(tmpSpecPath, JSON.stringify(rawSpecialty, null, 2));
    const specStore2 = new RoutingConfigStore({ configPath: tmpSpecPath });
    try {
      const r2 = new DynamicRouter({ configStore: specStore2 });
      const opusHigh = r2.route({
        tier: 'high',
        preferredProvider: 'claude-cli',
        preferredCapabilities: ['system_architecture', 'deep_reasoning'],
      });
      assert.equal(opusHigh.groupId, 'claude-opus');
      assert.equal(opusHigh.modelId, 'claude-heavy-high');

      const opusMed = r2.route({
        tier: 'medium',
        preferredProvider: 'claude-cli',
        preferredCapabilities: ['architecture', 'deep_reasoning'],
      });
      assert.equal(opusMed.groupId, 'claude-opus');
      assert.equal(opusMed.modelId, 'claude-heavy-medium');
    } finally {
      specStore2.close();
      fs.rmSync(tmpSpecDir, { recursive: true, force: true });
    }
  } finally {
    specialtyStore.close();
  }
});

test('specialty example keeps system_architecture on claude-opus (Opus is the system-architecture route when enabled)', () => {
  const specialty = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'config', 'routing.specialty.example.json'), 'utf8'),
  ) as { groups: Record<string, { capabilities?: string[] }> };
  const caps = specialty.groups['claude-opus']?.capabilities ?? [];
  assert.ok(caps.includes('system_architecture'), 'claude-opus must declare system_architecture');
  assert.ok(caps.includes('deep_reasoning'), 'claude-opus must declare deep_reasoning');
});

test('specialty example keeps Haiku on fast only: Claude low routes to Sonnet', () => {
  const raw = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'config', 'routing.specialty.example.json'), 'utf8'),
  ) as { groups: Record<string, { disabled?: boolean }> };
  raw.groups['claude-sonnet']!.disabled = false;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-claude-tiers-'));
  const tmpPath = path.join(tmpDir, 'routing.json');
  fs.writeFileSync(tmpPath, JSON.stringify(raw));
  const store = new RoutingConfigStore({ configPath: tmpPath });
  try {
    const router = new DynamicRouter({ configStore: store });
    const low = router.route({ tier: 'low', preferredProvider: 'claude-cli' });
    assert.equal(low.modelId, 'claude-heavy-medium');
    const fast = router.route({ tier: 'fast', preferredProvider: 'claude-cli' });
    assert.equal(fast.modelId, 'claude-light-low');
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
