import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { classifyPromptForTier } from '../src/router/auto-classifier.ts';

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

describe('auto classifier: Vietnamese input and common under-routing', () => {
  it('routes decomposed (NFD) Vietnamese the same as composed (NFC)', () => {
    for (const prompt of [
      'thiết kế lại kiến trúc định tuyến cho cả 2 repo',
      'rà soát bảo mật toàn bộ hệ thống',
      'kiểm tra hệ thống',
      'sửa lỗi websocket bị mất kết nối rồi viết test',
    ]) {
      const nfc = classifyPromptForTier(prompt.normalize('NFC'));
      const nfd = classifyPromptForTier(prompt.normalize('NFD'));
      assert.equal(nfd.recommendedTier, nfc.recommendedTier);
      assert.equal(nfd.workloadRole, nfc.workloadRole);
    }
  });

  it('treats data loss and odd behavior as a bug even without the word for it', () => {
    for (const prompt of [
      'Ưu hoá memory cho từng project, hiện giờ đang có biện tượng xong task là xoá luôn',
      'uu hoa memory, dang co hien tuong xong task la xoa luon',
      'sửa app, ghi chú cứ tự động xoá',
      'chỉnh lại memory, làm xong task là mất',
      'sửa phần lưu, cấu hình bị mất sau khi restart',
      'fix the notes page, my notes keep getting deleted',
      'update the cache, the session disappears after login',
    ]) {
      const res = classifyPromptForTier(prompt);
      assert.equal(res.recommendedTier, 'medium', `${prompt}: ${res.reason}`);
    }
    for (const prompt of [
      'xoá file tạm trong thư mục build',
      'đổi chữ thông báo khi bị mất mạng',
      'xong task thì xoá luôn nhánh cũ',
      'thêm cột tình trạng vào bảng',
      'tối ưu truy vấn, đảm bảo không bị mất dữ liệu',
    ]) {
      assert.ok(!classifyPromptForTier(prompt).signals.includes('floor:debug_symptom'), prompt);
    }
  });

  it('does not leave optimize, debug or small code requests on fast', () => {
    const cases: Array<[string, string]> = [
      ['ưu hóa phần này, sau đó update readme của core và assistant', 'medium'],
      ['tối ưu truy vấn sqlite trong memory store', 'low'],
      ['uu hoa phan nay, sau do update readme cua core va assistant', 'medium'],
      ['app bị crash khi khởi động, tìm nguyên nhân giúp mình', 'medium'],
      ['the app crashes on startup, find out why', 'medium'],
      ['viết hàm tính tổng mảng', 'low'],
      ['write a function that sums an array', 'low'],
      ['đổi tên biến `foo` thành `bar` trong src/a.ts', 'low'],
    ];
    for (const [prompt, tier] of cases) {
      assert.equal(classifyPromptForTier(prompt).recommendedTier, tier, prompt);
    }
    assert.equal(classifyPromptForTier('xem log daemon giúp mình').workloadRole, 'ops_diagnostic');
  });

  it('keeps simple prompts on fast', () => {
    for (const prompt of ['hello', 'cảm ơn nhé', 'sqlite là gì?', 'fix typo in README', 'dịch câu này sang tiếng Anh']) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'fast', prompt);
      assert.equal(cls.ambiguous, false, prompt);
      assert.ok(cls.confidence >= 0.75, `${prompt}: expected confidence >= 0.75, got ${cls.confidence}`);
    }
    assert.ok(classifyPromptForTier('dịch câu này sang tiếng Anh').confidence >= 0.8);
  });

  it('calibrates confidence and marks zero-signal/long-unclassified prompts as ambiguous', () => {
    for (const prompt of ['giúp mình xử lý ca này cho mượt hơn', 'what are them']) {
      const cls = classifyPromptForTier(prompt);
      assert.ok(cls.confidence < 0.55, `${prompt}: expected confidence < 0.55, got ${cls.confidence}`);
      assert.equal(cls.ambiguous, true, prompt);
      assert.ok(cls.signals.includes('low_signal:no_matches'), prompt);
    }

    const longUnclassified =
      'Mình vừa nhận được một đoạn mô tả khá dài từ phía vận hành nhưng chưa có tên file hay từ khoá kỹ thuật rõ ràng, nhờ bạn đọc qua rồi sắp xếp lại ý chính cho gọn gàng hơn chút.';
    const longCls = classifyPromptForTier(longUnclassified);
    assert.equal(longCls.recommendedTier, 'low');
    assert.ok(longCls.signals.includes('floor:long_unclassified'));
    assert.ok(longCls.confidence < 0.55, `expected confidence < 0.55, got ${longCls.confidence}`);
    assert.equal(longCls.ambiguous, true);
  });

  it('lifts runtime errors, stack traces, and colloquial code edits off fast while keeping typos fast', () => {
    const cases: Array<[string, string]> = [
      ['TypeError: Cannot read properties of undefined at app.js:42', 'medium'],
      ['ENOENT: no such file or directory', 'medium'],
      ['command failed with exit code 1', 'medium'],
      ['sửa lỗi đăng nhập', 'medium'],
      ['tối ưu 2 phần này ở bên core', 'low'],
      ['tách hàm này thành 2 phần', 'low'],
      ['viết giùm script bash nén thư mục', 'low'],
      ['extract this helper function', 'low'],
      ['chào bạn, sửa lỗi chính tả', 'fast'],
      ['fix typo in README', 'fast'],
    ];
    for (const [prompt, tier] of cases) {
      assert.equal(classifyPromptForTier(prompt).recommendedTier, tier, prompt);
    }
  });

  it('normalizes NFD Vietnamese in CLI route decompose and supports --min-tier / --escalate-ambiguous', () => {
    const prompt = 'Thiết kế kiến trúc bảo mật và sửa lỗi trong router';
    const nfcRes = runCli(['route', 'decompose', '--stdin', '--json'], prompt.normalize('NFC'));
    const nfdRes = runCli(['route', 'decompose', '--stdin', '--json'], prompt.normalize('NFD'));
    assert.equal(nfcRes.status, 0, nfcRes.stderr || nfcRes.stdout);
    assert.equal(nfdRes.status, 0, nfdRes.stderr || nfdRes.stdout);
    const nfcJson = JSON.parse(nfcRes.stdout) as { decomposition: { shouldDecompose: boolean; strategy: string } };
    const nfdJson = JSON.parse(nfdRes.stdout) as { decomposition: { shouldDecompose: boolean; strategy: string } };
    assert.equal(nfdJson.decomposition.shouldDecompose, nfcJson.decomposition.shouldDecompose);
    assert.equal(nfdJson.decomposition.strategy, nfcJson.decomposition.strategy);

    const minTierCls = classifyPromptForTier('hello', { minTier: 'medium' });
    assert.equal(minTierCls.recommendedTier, 'medium');
    assert.ok(minTierCls.signals.includes('override:min_tier'));

    const escalatedCls = classifyPromptForTier('giúp mình xử lý ca này cho mượt hơn', {
      escalateAmbiguousTo: 'medium',
    });
    assert.equal(escalatedCls.ambiguous, true);
    assert.equal(escalatedCls.recommendedTier, 'medium');
    assert.ok(escalatedCls.signals.includes('override:escalate_ambiguous'));

    const cliEsc = runCli([
      'route',
      'auto',
      '--prompt',
      'giúp mình xử lý ca này cho mượt hơn',
      '--escalate-ambiguous',
      'medium',
      '--config',
      EXAMPLE_CONFIG,
      '--json',
    ]);
    assert.equal(cliEsc.status, 0, cliEsc.stderr || cliEsc.stdout);
    const parsedEsc = JSON.parse(cliEsc.stdout) as {
      effectiveTier: string;
      classification: { recommendedTier: string; ambiguous: boolean };
    };
    assert.equal(parsedEsc.classification.ambiguous, true);
    assert.equal(parsedEsc.classification.recommendedTier, 'medium');
    assert.equal(parsedEsc.effectiveTier, 'medium');

    const badMin = runCli([
      'route',
      'auto',
      '--prompt',
      'hello',
      '--min-tier',
      'ultra',
      '--config',
      EXAMPLE_CONFIG,
      '--json',
    ]);
    assert.equal(badMin.status, 1);
    assert.equal(JSON.parse(badMin.stdout).error.code, 'INVALID_USAGE');
  });
});
