import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  assertNoSecretLeak,
  assertNotSensitiveWrite,
  assertPathWithinRoot,
  detectSecretPatterns,
  isSensitivePath,
  redactSensitiveText,
  redactUnknown,
  SafetyError,
} from '../src/safety/index.ts';

describe('Safety Module (fail-closed)', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'agy-v3-safety-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('blocks .env, .env.*, all *.env (including the-core.env), and key/token files', () => {
    const blocked = [
      '.env',
      '/etc/app/.env',
      '.env.local',
      '.env.production',
      'the-core.env',
      'deploy/the-core.env',
      'C:\\server\\prod.env',
      'local.env',
      'private.pem',
      'server.key',
      'id_ed25519',
      'client-secret.json',
      'oauth-tokens.json',
      'credentials.yaml',
      'google_accounts.json',
      'state.pbtxt',
    ];
    for (const p of blocked) {
      assert.equal(isSensitivePath(p), true, `Expected sensitive path to be blocked: ${p}`);
      assert.throws(
        () => assertNotSensitiveWrite([p]),
        SafetyError,
        `Expected SafetyError for ${p}`,
      );
    }
  });

  it('allows safe env templates and ordinary config/doc files', () => {
    const allowed = [
      '.env.example',
      '.env.sample',
      '.env.template',
      'the-core.env.example',
      'deploy/the-core.env.sample',
      'config/routing.example.json',
      'README.md',
    ];
    for (const p of allowed) {
      assert.equal(isSensitivePath(p), false, `Expected safe path to be allowed: ${p}`);
      assert.doesNotThrow(() => assertNotSensitiveWrite([p]));
    }
  });

  it('detects and redacts secrets while allowing safe placeholders', () => {
    const samples = [
      'sk-testsecretkey1234567890abcdef',
      'AIzaSyDummyKeyValue1234567890abcde',
      'ghp_ExampleFakeToken1234567890abcdef',
      'ya29.fake-oauth-token-12345',
      'Authorization: Bearer realTokenValue12345',
      'postgres://admin:superSecretPass@db.local/app',
      'api_key="myRealApiKey12345"',
    ];
    for (const sample of samples) {
      const patterns = detectSecretPatterns(sample);
      assert.ok(patterns.length > 0, `Expected secret detection for: ${sample}`);
      assert.throws(() => assertNoSecretLeak(sample, 'test-ctx'), SafetyError);

      const scrubbed = redactSensitiveText(sample);
      assert.match(scrubbed, /\[REDACTED/);
      assert.equal(scrubbed.includes('superSecretPass'), false);
      assert.equal(scrubbed.includes('myRealApiKey12345'), false);
      assert.equal(scrubbed.includes('realTokenValue12345'), false);
    }

    const placeholders = [
      'api_key=<YOUR_API_KEY>',
      'token=${MY_TOKEN}',
      'Authorization: Bearer [REDACTED]',
      'password=CHANGE_ME',
      'secret=process.env.MY_SECRET',
    ];
    for (const ok of placeholders) {
      assert.deepEqual(detectSecretPatterns(ok), [], `Unexpected detection for placeholder: ${ok}`);
      assert.doesNotThrow(() => assertNoSecretLeak(ok, 'placeholder'));
    }

    const redactedObj = redactUnknown({
      note: 'Bearer superSecretBearer123',
      token: 'plain-secret-value-999',
      safe: 'hello',
    }) as Record<string, unknown>;
    assert.equal(redactedObj.note, 'Bearer [REDACTED]');
    assert.equal(redactedObj.token, '[REDACTED]');
    assert.equal(redactedObj.safe, 'hello');
  });

  it('prevents path traversal outside allowed root', () => {
    const root = makeTempDir();
    const inside = path.join(root, 'nested', 'note.md');
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, 'ok', 'utf8');

    assert.equal(assertPathWithinRoot(root, 'nested/note.md'), path.resolve(inside));
    assert.throws(() => assertPathWithinRoot(root, '../escape.md'), SafetyError);
    assert.throws(() => assertPathWithinRoot(root, path.join(root, '..', 'outside.md')), SafetyError);
    assert.throws(() => assertPathWithinRoot(root, root), SafetyError);
    assert.doesNotThrow(() => assertPathWithinRoot(root, root, { allowSameDir: true }));
  });
});
