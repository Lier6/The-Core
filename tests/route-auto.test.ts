import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { classifyPromptForTier } from '../src/router/index.ts';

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
