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

  it('does not read "an toàn" or "hết lỗi" as whole scope', () => {
    for (const prompt of [
      'viết lại module xác thực cho an toàn',
      'viết lại module đăng nhập cho an toàn',
      'viết lại module này để hết lỗi',
    ]) {
      assert.equal(tierOf(prompt), 'medium', prompt);
    }
    assert.equal(tierOf('viết lại toàn module thanh toán'), 'high');
  });

  it('reads negation before the verb without mistaking "nội dung" for "đừng"', () => {
    for (const prompt of [
      'không viết lại toàn bộ hệ thống, chỉ sửa lỗi',
      'đừng có viết lại toàn bộ hệ thống',
      'khong viet lai toan bo he thong',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    for (const prompt of ['ung dung viet lai toan bo', 'nội dung app, viết lại toàn bộ', 'ứng dụng nội dung viết lại toàn bộ']) {
      assert.equal(tierOf(prompt), 'high', prompt);
    }
  });

  it('reads "why not rewrite" as a suggestion and knows Go as a port target', () => {
    for (const prompt of [
      'sao không viết lại toàn bộ hệ thống?',
      "why don't we rewrite the whole backend",
      'chuyển toàn bộ backend sang Go',
    ]) {
      assert.equal(tierOf(prompt), 'high', prompt);
    }
  });

  it('judges each clause on its own and keeps the heaviest', () => {
    for (const prompt of [
      'nguyên nhân là gì, sau đó viết lại toàn bộ hệ thống',
      'rewrite the whole backend; what is the best approach?',
      'rebuild the index, then rewrite the whole backend',
      'rebuild the index and rewrite the whole backend',
      'viết lại câu này, rồi viết lại toàn bộ backend',
    ]) {
      assert.equal(tierOf(prompt), 'high', prompt);
    }
  });

  it('finds the head noun across unknown words and in unaccented Vietnamese', () => {
    for (const prompt of ['rewrite the content management system', 'rewrite the email notification system']) {
      assert.equal(tierOf(prompt), 'high', prompt);
    }
    for (const prompt of ['viet lai email he thong', 'viết lại email hệ thống', 'rewrite the email for the system']) {
      assert.equal(tierOf(prompt), 'fast', prompt);
    }
  });

  it('does not push a small or unnamed conversion to high', () => {
    for (const prompt of ['convert this snippet to TypeScript', 'convert this JSON to TypeScript']) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    assert.equal(classifyPromptForTier('convert this JSON to TypeScript').ambiguous, true);
    assert.equal(tierOf('chuyển sang framework khác'), 'high');
  });

  it('treats a backticked name or a code file as one unit', () => {
    for (const prompt of ['refactor `parseDate`', 'rewrite src/app.ts']) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'low', prompt);
      assert.equal(cls.ambiguous, false, prompt);
    }
    assert.equal(tierOf('refactor the `auth` service'), 'medium');
  });

  it('counts a heavy rewrite as a system change', () => {
    for (const prompt of ['làm lại từ đầu', 'viết lại hệ thống đăng nhập']) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.workloadRole, 'deep_architect', prompt);
      assert.ok(cls.preferredCapabilities.includes('orchestrator'), prompt);
    }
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
