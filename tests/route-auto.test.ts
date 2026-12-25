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
