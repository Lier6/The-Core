import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyPromptForTier } from '../src/router/auto-classifier.ts';
import { detectRewriteWeight } from '../src/router/rewrite-intent.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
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

  const each = (tier: string, prompts: string[]) => {
    for (const prompt of prompts) assert.equal(tierOf(prompt), tier, prompt);
  };

  it('does not read a framework name such as node.js as a code file', () => {
    each('high', ['viết lại toàn bộ bằng node.js', 'rewrite everything in vue.js']);
    each('low', ['rewrite src/vue.js']);
  });

  it('knows phần mềm, thư mục, bài test and câu query', () => {
    each('high', ['viết lại phần mềm kế toán', 'viet lai phan mem ke toan']);
    each('medium', ['viết lại thư mục utils', 'viet lai thu muc utils']);
    each('low', ['viết lại bài test', 'viết lại câu query', 'viet lai cau query']);
  });

  it('does not read hết hạn, giá cả or "all tests pass" as whole scope', () => {
    each('medium', [
      'viết lại module xử lý token hết hạn',
      'viết lại module tính giá cả',
      'rewrite the auth module and make all tests pass',
    ]);
    each('high', ['viết lại hết module thanh toán', 'chuyển hết module này sang Go']);
  });

  it('keeps a rebuild of a service or layer as a rewrite', () => {
    each('high', ['rebuild the whole image service', 'rebuild the entire cache layer', 'rebuild the whole image cache service']);
    assert.notEqual(tierOf('rebuild the image for the app'), 'high');
  });

  it('carries the object, scope and negation across commas and "and"', () => {
    each('high', [
      'module thanh toán, viết lại toàn bộ',
      'viết lại module thanh toán, toàn bộ luôn',
      'the backend is messy, rewrite it',
    ]);
    each('fast', ['viết lại email này, toàn bộ', 'viết lại email này và làm lại cho gọn']);
    each('high', ['đọc email này, viết lại toàn bộ', "don't patch it, rewrite the whole backend"]);
    assert.notEqual(tierOf("don't refactor and rewrite the whole backend"), 'high');
    assert.notEqual(tierOf('đừng refactor và viết lại toàn bộ hệ thống'), 'high');
  });

  it('ignores objects and scope that follow but, until or để', () => {
    each('medium', [
      'rewrite the auth module but keep tests',
      'rewrite the auth module until all checks are green',
      'viết lại module xác thực để toàn bộ hệ thống nhanh hơn',
      'viết lại module thanh toán để dễ refactor toàn bộ hệ thống sau này',
      'rewrite the auth module so we can refactor the whole system later',
    ]);
    each('high', ['viet lai tu so 0']);
  });

  it('tells a suggestion or "sử dụng" apart from a negation', () => {
    each('high', [
      'sao mình không viết lại toàn bộ hệ thống?',
      'sao khong viet lai toan bo he thong',
      "why you don't rewrite the whole backend",
      'su dung viet lai toan bo he thong',
      'ap dung viet lai toan bo he thong',
    ]);
    assert.notEqual(tierOf('sao mình không nên viết lại toàn bộ hệ thống'), 'high');
  });

  it('does not let a negated verb swallow a contrasting rewrite verb', () => {
    each('high', [
      'đừng refactor mà viết lại toàn bộ backend',
      'đừng refactor mà hãy viết lại toàn bộ backend',
      "don't refactor but rewrite the whole backend",
      'đừng refactor module thanh toán mà viết lại toàn bộ',
      'thay vì refactor hãy viết lại toàn bộ backend',
    ]);
    for (const prompt of [
      'thay vì viết lại toàn bộ backend hãy sửa lỗi chính tả',
      "don't refactor or rewrite the whole backend",
      'đừng refactor hoặc viết lại toàn bộ hệ thống',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
  });

  it('recognizes logic/feature nouns and only trusts fast prose when direct', () => {
    each('high', [
      'viết lại logic gửi email trong toàn bộ hệ thống',
      'viet lai logic gui email trong toan bo he thong',
      'viết lại toàn bộ chức năng gửi email',
    ]);
    for (const prompt of [
      'rewrite the email sending logic',
      'viết lại chức năng gửi email',
      'viết lại tính năng đăng nhập',
      'rewrite the email feature',
    ]) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'medium', prompt);
      assert.equal(cls.ambiguous, false, prompt);
    }
    each('low', ['viết lại đoạn logic này']);
    for (const prompt of ['viết lại bộ gửi email', 'rewrite the tokenizer for email']) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'fast', prompt);
      assert.equal(cls.ambiguous, true, prompt);
      assert.ok(cls.confidence < 0.84, `${prompt}: ${cls.confidence}`);
    }
    for (const prompt of [
      'viết lại câu này cho hay hơn',
      'viết lại email này lịch sự hơn',
      'rewrite the system prompt',
      'viết lại từ đầu đoạn văn này',
    ]) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'fast', prompt);
      assert.equal(cls.ambiguous, false, prompt);
      assert.equal(cls.confidence, 0.84, prompt);
    }
  });

  it('only skips là gì / what is when asking the definition of the verb itself', () => {
    each('high', ['viết lại toàn bộ hệ thống xem lỗi là gì', 'rewrite what is in the whole payment module']);
    each('medium', ['rewrite what is in the payment module']);
    each('fast', ['refactor là gì', 'viết lại từ đầu là gì', 'what does rewrite from scratch mean', 'what is refactor']);
  });

  it('catches negations with intervening words without breaking suggestions', () => {
    for (const prompt of [
      "I don't want to rewrite the whole backend",
      'never rewrite the whole backend',
      'đừng tự ý viết lại toàn bộ hệ thống',
      'dung tu y viet lai toan bo he thong',
      'không cần phải viết lại toàn bộ hệ thống',
      'avoid rewriting the whole backend',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('high', ['sao mình không thử viết lại toàn bộ hệ thống?', "why don't we rewrite the whole backend"]);
  });

  it('handles unaccented het and toan safely', () => {
    each('high', [
      'viet lai het module thanh toan',
      'viet lai toan module thanh toan',
      'module thanh toan viet lai het luon',
    ]);
    each('medium', ['viet lai module xu ly token het han', 'viet lai module dang nhap cho an toan']);
    each('low', ['viet lai ham thanh toan module']);
  });

  it('reads "redo" in undo/redo as a feature name, not as a verb', () => {
    for (const prompt of [
      'implement undo/redo for the app',
      'implement undo and redo for the app',
      'thêm undo, redo cho ứng dụng',
      'thêm nút redo cho ứng dụng',
      'add a redo button to the app',
      'clear the redo history of the app',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
    }
    each('high', ['redo the entire frontend', 'undo it and redo the whole app']);
  });

  it('does not read "không chỉ" or "don\'t just" as a refusal', () => {
    each('high', [
      'không chỉ viết lại toàn bộ backend',
      'khong chi viet lai toan bo backend',
      "don't just rewrite the whole backend, redesign the database too",
    ]);
    assert.notEqual(tierOf("we can't just rewrite the whole backend"), 'high');
  });

  it('does not count building and running as a rewrite', () => {
    for (const prompt of [
      'rebuild the project and run tests',
      'rebuild the app, then deploy',
      'rebuild the repo then restart the server',
      'rebuild the project rồi chạy test',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
    }
    each('high', ['rebuild the app from the ground up', 'rebuild the app']);
  });

  it('does not read the verb "react" as a port target', () => {
    for (const prompt of ['move the button to react to clicks', 'switch the menu to react on hover']) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
    }
    each('high', ['port the project from Vue to React', 'migrate the app to react to improve speed']);
  });

  it('normalizes curly apostrophes before negation, suggestions, and possessives', () => {
    assert.notEqual(tierOf('don\u2019t rewrite the whole backend'), 'high');
    each('high', ['why don\u2019t we rewrite the whole backend', 'don\u2019t just rewrite the whole backend']);
    each('low', ['rewrite the app\u2019s login button']);
  });

  it('catches negation gaps with pronouns and rather than', () => {
    for (const prompt of [
      "I don't want you to rewrite the whole backend",
      "I don't need me to rewrite the whole backend",
      "we don't want us to rewrite the whole backend",
      'rather than rewrite the whole backend, fix the bug',
      'fix the bug rather than rewrite the whole backend',
      'không muốn bạn viết lại toàn bộ hệ thống',
      'không cần mình viết lại toàn bộ hệ thống',
      'không muốn tôi viết lại toàn bộ hệ thống',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('high', ['rather than refactor, rewrite the whole backend', "don't patch it, rather rewrite the whole backend"]);
  });

  it('bridges possessive nouns to the head noun', () => {
    for (const prompt of ["rewrite the project's readme", "rewrite the apps' readme"]) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'fast', prompt);
      assert.equal(cls.ambiguous, false, prompt);
      if (prompt === "rewrite the project's readme") assert.equal(cls.confidence, 0.84, prompt);
    }
    each('low', ["rewrite the app's login button"]);
    each('medium', ["rewrite the project's auth module"]);
    each('high', ["rewrite the user's app"]);
  });

  it('keeps high confidence when a prompt is already high before unnamed rewrite', () => {
    for (const prompt of [
      'audit security and concurrency, rewrite from scratch',
      'thiết kế bảo mật và concurrency, làm lại từ đầu',
    ]) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'high', prompt);
      assert.equal(cls.ambiguous, false, prompt);
      assert.ok(!cls.signals.includes('rule:rewrite_unnamed'), prompt);
    }
    for (const prompt of ['làm lại từ đầu', 'refactor toàn bộ']) {
      const bare = classifyPromptForTier(prompt);
      assert.equal(bare.recommendedTier, 'high', prompt);
      assert.equal(bare.ambiguous, true, prompt);
    }
  });

  it('does not read ambiguous words next, express, or spring as port targets', () => {
    for (const prompt of [
      'move the settings page to next week',
      'move the settings page to next sprint',
      'move the settings page to next page',
      'switch the payment flow to express checkout',
      'move the launch page to spring 2027',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('high', [
      'port the app to Next.js',
      'migrate the frontend to nextjs',
      'port the website to next',
      'migrate the backend to Express',
      'migrate the backend to Spring',
      'port the app to Swift',
    ]);
  });

  it('reads rewrite rules and url rewrite as nouns, not redo verbs', () => {
    for (const prompt of [
      'fix the nginx rewrite rules for the website',
      'add url rewrite for the website',
      'update the rewrite config for the website',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('low', ['rewrite the nginx rewrite rules for the website']);
  });

  it('does not treat idiomatic or beneficiary "all" as whole scope', () => {
    each('medium', [
      'rewrite the auth module for all users',
      'rewrite the auth module to support all users',
      "rewrite the auth module that doesn't work at all",
      'first of all, rewrite the auth module',
    ]);
    each('high', ['rewrite all of the auth module', 'rewrite all auth modules']);
  });

  it('stays confident on short lookups and read-only git commands', () => {
    for (const prompt of [
      'git log',
      'git diff HEAD~1',
      'where is the sqlite database?',
      'sqlite ở đâu?',
      'X là gì',
      'sqlite là gì',
      'docker là gì',
      'what is oauth?',
    ]) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'fast', prompt);
      assert.equal(cls.ambiguous, false, prompt);
    }
    assert.equal(classifyPromptForTier('còn cái sqlite').ambiguous, true);
  });

  it('reads "không được nên" as a failure report, not a refusal', () => {
    each('high', [
      'module này chạy không được nên viết lại toàn bộ',
      'module nay chay khong duoc nen viet lai toan bo',
      'module này chạy chưa được nên viết lại toàn bộ',
    ]);
    assert.notEqual(tierOf('không được viết lại toàn bộ hệ thống'), 'high');
  });

  it('keeps a leading code ref as the object when a container follows', () => {
    each('low', ['rewrite `parseDate` in the app', 'viết lại src/app.ts trong hệ thống', 'rewrite the `parseDate` of the backend']);
    each('medium', ['refactor the `auth` service']);
  });

  it('counts all / tất cả only next to the verb, the object or the clause end', () => {
    each('medium', [
      'viết lại module xử lý tất cả đơn hàng',
      'viet lai module xu ly tat ca don hang',
      'rewrite the auth module that handles all requests',
      'rewrite the auth module that sends all requests to api',
    ]);
    each('high', [
      'rewrite all auth modules',
      'rewrite all of our old auth modules',
      'tất cả module cần viết lại',
      'tất cả các module cần viết lại',
      'viết lại module, tất cả luôn',
      'viết lại giúp mình tất cả module thanh toán',
      'module thanh toán cần viết lại tất cả',
    ]);
  });

  it('does not read "người dùng" and similar compounds as "đừng"', () => {
    each('high', [
      'module nguoi dung viet lai toan bo',
      'he thong tin dung viet lai toan bo',
      'module hinh dung viet lai toan bo',
      'module tuyen dung viet lai toan bo',
      'module tieu dung viet lai toan bo',
    ]);
    assert.notEqual(tierOf('dung viet lai toan bo he thong'), 'high');
  });

  it('keeps a negation across completely / hoàn toàn', () => {
    for (const prompt of [
      "don't completely rewrite the whole backend",
      "don't entirely rewrite the whole backend",
      'never fully rewrite the whole backend',
      'không hoàn toàn viết lại hệ thống',
      'khong hoan toan viet lai he thong',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
  });

  it('inherits the object across then, rồi, sau đó and so', () => {
    each('high', [
      'fix the auth module then rewrite it from scratch',
      'sửa module thanh toán rồi viết lại từ đầu',
      'xem module thanh toán sau đó viết lại toàn bộ',
      'refactor failed so rewrite the whole backend',
      'the build keeps breaking so we should rewrite the whole backend',
      'the backend is messy so I need to rewrite it',
    ]);
  });

  it('still treats "so we can" and "so that" as a goal, not a request', () => {
    each('medium', [
      'rewrite the auth module so we can refactor the whole system later',
      'rewrite the auth module so that all of the app is faster',
    ]);
  });

  it('reads "rewrite proxy server" as a verb and rewrite rules as a noun', () => {
    each('high', ['rewrite proxy server from scratch']);
    for (const prompt of [
      'fix rewrite rules for the website',
      'the rewrite rules for the website are broken',
      'sửa rewrite rules cho website',
      'thêm rewrite config cho website',
      'rewrite rules for the website are broken',
      'rewrite directives in the app config',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
    }
  });

  it('keeps an already-high prompt confident when the redo verb has no object', () => {
    const cls = classifyPromptForTier('audit security and concurrency, refactor');
    assert.equal(cls.recommendedTier, 'high');
    assert.equal(cls.ambiguous, false);
  });

  it('recognizes verb variants for rewrite, rebuild, refactor, and redesign', () => {
    each('high', [
      'the payment module must be rewritten from scratch',
      'refactoring the whole codebase',
      'rebuilding the app from scratch',
      'redesigning the entire frontend',
      'the backend needs to be rebuilt',
      'this rewrites the whole backend',
    ]);
    assert.notEqual(tierOf('rebuilding the cache'), 'high');
    assert.equal(detectRewriteWeight('rebuilding the project and running tests'), undefined);
  });

  it('does not treat location or container nouns as the redo object', () => {
    for (const prompt of [
      'rewrite the login handler in the backend',
      'rewrite the error handling in the app',
      'rewrite the retry policy of the backend',
      'viết lại bộ xử lý đăng nhập trong hệ thống',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('medium', ['rewrite the auth module in the backend']);
  });

  it('bounds negation carry when a comma intervenes or the first verb has its own object', () => {
    each('high', [
      "don't refactor the tests, and rewrite the whole backend",
      "don't refactor, and rewrite the whole backend",
      'đừng refactor test và viết lại toàn bộ backend',
    ]);
  });

  it('distinguishes English infinitive "to go" from porting to Go', () => {
    for (const prompt of [
      'switch the settings page to go dark',
      'switch the app to go offline',
      'switch the flow to go with dark mode',
      'move the button to go in the sidebar',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('high', [
      'port the backend to go',
      'port the backend to go from python',
      'port the backend to go for speed',
      'chuyển toàn bộ backend sang Go cho nhanh',
    ]);
  });

  it('handles rewrite rules nouns and real rewrite requests in both directions', () => {
    for (const prompt of [
      'check rewrite rules',
      'debug rewrite rules',
      'remove rewrite config',
      'apache rewrite rules',
      'kiểm tra rewrite rules',
      'check all rewrite rules',
    ]) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
    each('high', ['rewrite rules for the whole billing system from scratch']);
  });

  it('splits "so" request leads like please, let\'s, just, and now we should', () => {
    each('high', [
      'the build keeps breaking so please rewrite the whole backend',
      "refactor failed so let's rewrite the whole backend",
      'it is slow so just rewrite the whole backend',
      'it is broken so now we should rewrite the whole backend',
    ]);
  });

  it('does not inherit a container noun across "then" from a read/run clause', () => {
    for (const prompt of [
      'run tests on the whole project then rebuild',
      'run lint on the whole project then rebuild',
      'check logs in the backend then rebuild',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
  });

  it('handles unaccented dung compounds and "cac/moi nguoi dung" negation', () => {
    each('high', [
      'module chan dung viet lai toan bo',
      'module cong dung viet lai toan bo',
    ]);
    for (const prompt of [
      'cac nguoi dung viet lai toan bo',
      'moi nguoi dung viet lai toan bo',
    ]) {
      assert.notEqual(tierOf(prompt), 'high', prompt);
    }
  });

  it('takes the port target from the verb phrase, not from a goal aside', () => {
    each('low', [
      'rewrite this function so it is easy to port to python',
      'viết lại hàm này để sau chuyển sang Go',
    ]);
    each('medium', ['rewrite the auth module so we can later move to fastify']);
    each('high', ['migrate the service so it runs faster to rust']);
  });

  it('carries a refusal across "hay" (or)', () => {
    for (const prompt of ['đừng refactor hay viết lại hệ thống', 'khong refactor hay viet lai he thong']) {
      assert.equal(detectRewriteWeight(prompt), undefined, prompt);
    }
    each('high', ['viết lại cho hay, viết lại toàn bộ hệ thống']);
  });

  it('skips adverbs when looking for what a container noun contains', () => {
    for (const prompt of ['rewrite completely in the backend', 'rewrite entirely in the app', 'rewrite fully in the app']) {
      assert.equal(detectRewriteWeight(prompt), 'high', prompt);
    }
  });

  it('does not read "chân dung" as "đừng" or "go-live" as the Go language', () => {
    each('high', ['chân dung viet lai toan bo']);
    assert.equal(detectRewriteWeight('chuyển hàm này sang go-live'), undefined);
  });

  it('reads short "which file" and "how many" questions as confident lookups', () => {
    for (const prompt of ['hàm parse config là file nào', 'ham parse config la file nao', 'file config ở đâu']) {
      const cls = classifyPromptForTier(prompt);
      assert.equal(cls.recommendedTier, 'fast', prompt);
      assert.equal(cls.ambiguous, false, prompt);
    }
  });

  it('does not treat a long question with one signal as a confident lookup', () => {
    const prompt =
      'where is the sqlite that we talked about the other day when we were looking around in the morning?';
    assert.ok(prompt.length > 80);
    const cls = classifyPromptForTier(prompt);
    assert.equal(cls.recommendedTier, 'fast');
    assert.equal(cls.ambiguous, true);
  });

  it('locks the 3-example preset routing table in docs/ROUTING.md', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'readme-preset-'));
    try {
      const preset = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'config/routing.preset.agy-claude.example.json'), 'utf8'),
      );
      for (const id of ['claude-opus', 'claude-sonnet']) {
        preset.groups[id].disabled = false;
      }
      const configPath = path.join(dir, 'routing.json');
      fs.writeFileSync(configPath, JSON.stringify(preset));
      const route = (prompt: string, headroom?: string) => {
        const args = [
          path.join(REPO_ROOT, 'bin/the-core.ts'),
          'route',
          'auto',
          '--prompt',
          prompt,
          '--config',
          configPath,
          '--breaker-db',
          path.join(dir, 'breaker.sqlite'),
          '--dry-run',
          '--json',
          ...(headroom ? ['--provider-headroom', headroom] : []),
        ];
        const env = { ...process.env };
        delete env.THE_CORE_CAPABILITY_MODE;
        const res = spawnSync(process.execPath, args, { encoding: 'utf8', env });
        assert.equal(res.status, 0, res.stderr);
        return JSON.parse(res.stdout) as { effectiveTier: string; groupId: string };
      };
      const exampleSection = ([file, heading, footer]: [string, string, string]) => {
        const readme = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
        const start = readme.indexOf(heading);
        assert.ok(start >= 0, `${file} example section`);
        const end = readme.indexOf(footer, start);
        assert.ok(end > start, `${file} example section footer`);
        return readme.slice(start, end);
      };
      const sections = [
        exampleSection(['docs/ROUTING.md', '## 3 real examples', 'See `groupId`']),
        exampleSection(['docs/ROUTING.vi.md', '## 3 ví dụ chạy thật', 'Xem trường `groupId`']),
      ];
      const casesOf = (section: string) => {
        const commands = [...section.matchAll(/route auto --prompt "([^"]+)"(?: --provider-headroom (\S+))? --dry-run/g)];
        const rows = section
          .split('\n')
          .filter((line) => line.startsWith('|'))
          .slice(2)
          .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
        assert.equal(rows.length, 3);
        assert.equal(commands.length, rows.length * 2);
        const groupIn = (cell: string) => [...cell.matchAll(/`([a-z]+(?:-[a-z]+)+)`/g)].at(-1)![1]!;
        // Rows are in command order: each has one run without quota and one with it.
        return commands.map((command, i): [string, string | undefined, string, string] => {
          const [, tier, plain, withQuota] = rows[Math.floor(i / 2)]!;
          const headroom = command[2];
          return [command[1]!, headroom, tier!.replaceAll('`', ''), groupIn(headroom ? withQuota! : plain!)];
        });
      };
      const cases = sections.flatMap(casesOf);
      for (const [prompt, headroom, expectedTier, expectedGroup] of cases) {
        const out = route(prompt, headroom);
        const label = `${prompt} (${headroom ?? 'no headroom'})`;
        assert.equal(out.effectiveTier, expectedTier, label);
        assert.equal(out.groupId, expectedGroup, label);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads code nouns after a prose word as code', () => {
    for (const prompt of ['rewrite the message parser', 'refactor the message handler']) {
      assert.equal(detectRewriteWeight(prompt), 'medium', prompt);
    }
    for (const prompt of ['rewrite the email validator', 'viết lại email validator']) {
      assert.equal(detectRewriteWeight(prompt), 'low', prompt);
    }
  });

  it('does not size a text about a redo, or a build run again, as a rewrite', () => {
    for (const prompt of [
      'viết commit message cho đợt refactor hệ thống',
      'write a commit message for the system refactor',
      'soạn mô tả PR cho đợt viết lại toàn bộ backend',
      'rebuild the app and redeploy',
      'rebuild the project then commit',
    ]) {
      assert.equal(detectRewriteWeight(prompt.toLowerCase()), undefined, prompt);
    }
    assert.equal(tierOf('refactor the system then write a commit message'), 'high');
    assert.equal(tierOf('viết tài liệu cho backend để viết lại toàn bộ hệ thống'), 'high');
  });

  it('keeps direct prose detection when a file ref precedes it in the clause', () => {
    assert.equal(detectRewriteWeight('in src/a/very/long/path/name.ts rewrite the comment'), 'text');
    assert.equal(detectRewriteWeight('rewrite the comment in src/a/very/long/path/name.ts'), 'text');
  });

  it('trusts an English lookup question only with a question mark', () => {
    assert.equal(classifyPromptForTier('where is the config?').ambiguous, false);
    assert.equal(classifyPromptForTier('where is the config').ambiguous, true);
  });

  it('leaves confidence alone when another floor already explains the tier', () => {
    const cls = classifyPromptForTier('rewrite, then check git status in src/a.ts and run npm test');
    assert.equal(cls.recommendedTier, 'medium');
    assert.ok(!cls.signals.includes('low_signal:no_object'), cls.signals.join(','));
  });

  it('stays fast on long tokens, whitespace and many clauses', () => {
    const started = process.cpuUsage();
    for (const prompt of [
      `rewrite ${'a/'.repeat(25_000)}`,
      `rewrite ${'a.'.repeat(25_000)}`,
      `rewrite ${'app '.repeat(12_500)}`,
      `rewrite ${'`'.repeat(50_000)}`,
      `rewrite ${' '.repeat(50_000)}app`,
      `rewrite ${'\n'.repeat(25_000)}app`,
      'viết lại, '.repeat(5_000),
      `${'đừng '.repeat(10_000)}viết lại`,
      `rebuild ${'cache '.repeat(25_000)}foo`,
      'rewrite '.repeat(6_000),
      'rewrite app '.repeat(4_000),
    ]) {
      classifyPromptForTier(prompt);
    }
    detectRewriteWeight(`rewrite ${' '.repeat(50_000)}app`);
    const used = process.cpuUsage(started);
    const elapsed = (used.user + used.system) / 1000;
    assert.ok(elapsed < 3000, `${elapsed.toFixed(0)}ms`);
  });
});
