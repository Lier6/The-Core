import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPromptForTier } from '../src/router/auto-classifier.ts';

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
      assert.equal(classifyPromptForTier(prompt).recommendedTier, 'fast', prompt);
    }
  });
});
