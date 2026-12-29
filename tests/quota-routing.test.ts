import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyPromptForTier } from '../src/router/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

test('features, slowness and plain edits no longer land on fast', () => {
  const cases: Array<[string, string]> = [
    ['thêm tính năng lọc theo ngày vào trang danh sách', 'medium'],
    ['them tinh nang dat lich', 'medium'],
    ['add a dark mode button', 'medium'],
    ['web load chậm quá, xem sao', 'medium'],
    ['the page loads too slow', 'medium'],
    ['so sánh ưu nhược điểm kiến trúc monolith và microservice', 'medium'],
    ['thêm cột email vào bảng user', 'low'],
    ['đổi màu nút sang xanh', 'low'],
    ['commit và push giúp mình', 'low'],
    ['cho mình biết thêm về redis', 'fast'],
    ['commit là gì', 'fast'],
    ['chào bạn', 'fast'],
  ];
  for (const [prompt, tier] of cases) assert.equal(classifyPromptForTier(prompt).recommendedTier, tier, prompt);
});

test('--provider-headroom moves work to the CLI with more quota left', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-routing-'));
  const preset = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'config/routing.preset.agy-claude.example.json'), 'utf8'));
  for (const id of ['claude-opus', 'claude-sonnet']) {
    delete preset.groups[id].disabled;
    preset.groups[id].enabled = true;
  }
  const config = path.join(dir, 'routing.json');
  fs.writeFileSync(config, JSON.stringify(preset));
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [path.join(REPO_ROOT, 'bin/the-core.ts'), 'route', ...args, '--config', config, '--dry-run', '--json'], { encoding: 'utf8' });
  const provider = (tier: string, caps: string, headroom?: string, ...extra: string[]) => {
    const res = cli(tier, '--preferred-capabilities', caps, ...(headroom ? ['--provider-headroom', headroom] : []), ...extra);
    assert.equal(res.status, 0, res.stderr);
    const json = JSON.parse(res.stdout) as { provider: string; effectiveTier: string };
    assert.equal(json.effectiveTier, tier);
    return json.provider;
  };
  const coding = 'orchestrator,agentic_coding,code';
  try {
    assert.equal(provider('medium', coding), 'agy-cli');
    assert.equal(provider('medium', coding, 'agy-cli=90,claude-cli=90'), 'agy-cli');
    assert.equal(provider('medium', coding, 'agy-cli=15,claude-cli=60'), 'claude-cli');
    assert.equal(provider('low', 'code', 'agy-cli=40,claude-cli=80'), 'claude-cli');
    assert.equal(provider('low', 'code', 'agy-cli=80,claude-cli=40'), 'agy-cli');
    // A much fuller quota makes up for the agy-only "orchestrator" capability.
    assert.equal(provider('medium', coding, 'agy-cli=41,claude-cli=85'), 'claude-cli');
    // Small differences must not flip the CLI.
    assert.equal(provider('low', 'code', 'agy-cli=76,claude-cli=99'), 'agy-cli');
    // An explicit choice wins over quota.
    assert.equal(provider('medium', coding, 'agy-cli=5,claude-cli=90', '--provider', 'agy-cli'), 'agy-cli');
    assert.notEqual(cli('low', '--provider-headroom', 'agy-cli=140').status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
