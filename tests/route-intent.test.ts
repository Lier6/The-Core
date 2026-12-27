import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RoutingConfigStore } from '../src/config/index.ts';
import { classifyPromptForTier } from '../src/router/auto-classifier.ts';
import { planLoadDecomposition } from '../src/router/load-splitter.ts';
import { DynamicRouter } from '../src/router/router.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

test('export-only prompts stay light', () => {
  for (const prompt of [
    'Xuất file STL',
    'Thiết kế xong rồi, xuất toàn bộ file STEP và 3MF',
    'xuat file stl di',
    'export all STL files',
  ]) {
    const cls = classifyPromptForTier(prompt);
    assert.equal(cls.recommendedTier, 'low', prompt);
    assert.equal(cls.workloadRole, 'targeted_edit', prompt);
    assert.equal(planLoadDecomposition(prompt, cls).shouldDecompose, false, prompt);
  }
  for (const prompt of ['Thêm tính năng xuất file csv cho router', 'Sửa lỗi xuất file STL']) {
    assert.ok(!classifyPromptForTier(prompt).signals.includes('rule:export_only'), prompt);
  }
});

test('3D design goes high and mutating design prefers the orchestrator', () => {
  for (const prompt of ['Thiết kế file 3D cho hộp đựng mạch', 'Dựng mô hình CAD giá đỡ rồi xuất file STL']) {
    const cls = classifyPromptForTier(prompt);
    assert.equal(cls.recommendedTier, 'high', prompt);
    assert.equal(cls.workloadRole, 'deep_architect', prompt);
    assert.equal(cls.preferredCapabilities[0], 'design_3d', prompt);
  }
  const mutating = classifyPromptForTier('Thiết kế kiến trúc module router mới và triển khai');
  assert.equal(mutating.workloadRole, 'deep_architect');
  assert.equal(mutating.preferredCapabilities[0], 'orchestrator');
  const readOnly = classifyPromptForTier('Thiết kế kiến trúc cho module router mới');
  assert.equal(readOnly.preferredCapabilities[0], 'architecture');
});

test('a claude-opus group declaring design_3d wins 3D design', () => {
  const raw = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'config', 'routing.specialty.example.json'), 'utf8'),
  ) as { groups: Record<string, { disabled?: boolean; capabilities: string[] }> };
  const opus = raw.groups['claude-opus']!;
  opus.disabled = false;
  opus.capabilities = [...new Set(['design_3d', ...opus.capabilities])];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-design3d-'));
  const tmpPath = path.join(tmpDir, 'routing.json');
  fs.writeFileSync(tmpPath, JSON.stringify(raw));
  const store = new RoutingConfigStore({ configPath: tmpPath });
  try {
    const router = new DynamicRouter({ configStore: store });
    const pick = (prompt: string) => {
      const cls = classifyPromptForTier(prompt);
      return router.route({ tier: cls.recommendedTier, preferredCapabilities: cls.preferredCapabilities }).groupId;
    };
    assert.equal(pick('Thiết kế file 3D cho hộp đựng mạch'), 'claude-opus');
    assert.equal(pick('Thiết kế kiến trúc module router mới và triển khai'), 'orchestrator-coder');
    assert.equal(pick('Xuất file STL'), 'light-ops');
  } finally {
    store.close();
  }
});
