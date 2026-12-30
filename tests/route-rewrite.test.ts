import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyPromptForTier } from '../src/router/auto-classifier.ts';

const tierOf = (prompt: string) => classifyPromptForTier(prompt).recommendedTier;

describe('auto classifier: rewrite / redo / port intent', () => {
  it('routes whole-scope rewrites to high in Vietnamese and English', () => {
    for (const prompt of [
      'Viết lại toàn bộ module thanh toán',
      'viết lại hệ thống đăng nhập',
      'làm lại từ đầu trang quản trị',
      'đập đi xây lại cả backend',
      'viet lai toan bo module thanh toan',
      'module thanh toán cần viết lại toàn bộ',
      'thiết kế lại toàn bộ luồng đặt hàng',
      'chuyển app này sang framework khác',
      'chuyển dự án từ Express qua Fastify',
      'rewrite the payment module from scratch',
      'rewrite the whole authentication service',
      'redo the entire frontend',
      'refactor the whole codebase',
      'rebuild the app from the ground up',
      'port the project from Vue to React',
      'migrate our backend to another framework',
      'rewrite the message queue service from scratch',
    ]) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'high', prompt);
      assert.equal(cls.ambiguous, false, prompt);
    }
  });

  it('routes a single component rewrite to medium and a single function to low or medium', () => {
    for (const prompt of ['viết lại module thanh toán', 'rewrite the auth service']) {
      assert.equal(tierOf(prompt), 'medium', prompt);
    }
    for (const prompt of ['viết lại hàm này', 'rewrite this function', 'chuyển hàm này sang TypeScript']) {
      assert.ok(['low', 'medium'].includes(tierOf(prompt)), `${prompt}: ${tierOf(prompt)}`);
    }
  });

  it('never pushes light text work, questions or negated rewrites to high', () => {
    for (const prompt of [
      'viết lại câu này cho hay hơn',
      'viết lại toàn bộ đoạn văn này cho gọn',
      'viết lại email này lịch sự hơn',
      'rewrite this whole paragraph to sound friendlier',
      'rewrite the system prompt',
      'viết lại cho hay hơn',
      'cả nhà ơi viết lại lời chúc này giúp mình',
      'rewrite our website copy',
      'sửa lỗi chính tả',
      'git status là gì',
      'refactor là gì',
      'what does rewrite from scratch mean',
    ]) {
      assert.equal(tierOf(prompt), 'fast', prompt);
    }
    assert.notEqual(tierOf('đừng viết lại toàn bộ module, chỉ sửa lỗi chính tả'), 'high');
  });

  it('does not answer fast with confidence when there is too little signal', () => {
    for (const prompt of ['viết lại', 'làm lại đi', 'redo it', 'toàn bộ module thanh toán', 'còn cái sqlite']) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.ambiguous, true, prompt);
      assert.ok(cls.confidence <= 0.55, `${prompt}: ${cls.confidence}`);
    }
    for (const prompt of ['làm lại từ đầu', 'refactor toàn bộ']) {
      const bare = classifyPromptForTier(prompt);
      assert.equal(bare.recommendedTier, 'high', prompt);
      assert.equal(bare.ambiguous, true, prompt);
    }
  });
});
