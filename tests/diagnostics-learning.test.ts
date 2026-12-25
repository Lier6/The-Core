import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { buildInsight, runSelfcheck } from '../src/diagnostics/index.ts';
import { GroupCircuitBreaker } from '../src/circuit-breaker/index.ts';
import { inspectMemoryDriftReadOnly, MemoryStore } from '../src/memory/index.ts';
import {
  redactDiagnosticText,
  redactDiagnosticUnknown,
  redactHomePath,
  SafetyError,
  USER_HOME_TOKEN,
} from '../src/safety/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'the-core.ts');
const EXAMPLE_CONFIG = path.join(REPO_ROOT, 'config', 'routing.example.json');

function runCli(args: string[], env?: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    shell: false,
    env: env ?? process.env,
  });
}

function writeSkill(root: string, slug: string, content: string): string {
  const dir = path.join(root, slug);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, content, 'utf8');
  return file;
}

describe('Diagnostics (selfcheck / insight), Learning workflow, and Home path redaction', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'agy-v3-diag-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('redacts Windows and POSIX user home paths (raw, forward-slash, JSON-escaped) with boundaries', () => {
    const winHome = 'C:\\Users\\alice';
    assert.equal(
      redactHomePath('file=C:\\Users\\alice\\project\\notes.md', winHome),
      `file=${USER_HOME_TOKEN}\\project\\notes.md`,
    );
    assert.equal(
      redactHomePath('file=c:/users/alice/project/notes.md', winHome),
      `file=${USER_HOME_TOKEN}/project/notes.md`,
    );
    assert.equal(
      redactHomePath(JSON.stringify({ p: 'C:\\Users\\alice\\a.md' }), winHome),
      JSON.stringify({ p: `${USER_HOME_TOKEN}\\a.md` }),
    );
    // Boundary safety: must not corrupt sibling user folder alice2
    assert.equal(
      redactHomePath('C:\\Users\\alice2\\file.md', winHome),
      'C:\\Users\\alice2\\file.md',
    );

    const posixHome = '/home/bob';
    assert.equal(
      redactHomePath('root=/home/bob/.agents/skills', posixHome),
      `root=${USER_HOME_TOKEN}/.agents/skills`,
    );
    assert.equal(
      redactHomePath('root=/home/bobby/skills', posixHome),
      'root=/home/bobby/skills',
    );

    const combined = redactDiagnosticText(
      'err at /Users/carol/app token=sk-testsecretkey1234567890abcd',
      '/Users/carol',
    );
    assert.equal(combined.includes('/Users/carol'), false);
    assert.equal(combined.includes('sk-testsecretkey1234567890abcd'), false);
    assert.ok(combined.includes(USER_HOME_TOKEN));

    const deepObj = redactDiagnosticUnknown(
      { nested: { path: '/Users/carol/cfg.json', api_key: 'myRealSecretValue999' } },
      '/Users/carol',
    ) as { nested: { path: string; api_key: string } };
    assert.equal(deepObj.nested.path, `${USER_HOME_TOKEN}/cfg.json`);
    assert.equal(deepObj.nested.api_key, '[REDACTED]');
  });

  it('selfcheck emits CORE-1xxx/2xxx/3xxx, treats symlink blocks as INFO, preserves legacy DB, and stays strictly read-only', () => {
    const emptyRoot = makeTempDir('agy-v3-sc-empty-');
    const emptySkills = makeTempDir('agy-v3-sc-skills-');
    const extDir = makeTempDir('agy-v3-sc-ext-');
    writeSkill(extDir, 'ext-link', '---\nname: Ext Link\n---\nBody.\n');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(path.join(extDir, 'ext-link'), path.join(emptySkills, 'ext-link'), linkType);

    // Legacy v2 DB file (must be reported as INFO and never deleted)
    fs.mkdirSync(path.join(emptyRoot, 'data'), { recursive: true });
    const legacyDb = path.join(emptyRoot, 'data', 'index.sqlite');
    fs.writeFileSync(legacyDb, 'legacy-placeholder', 'utf8');

    const report = runSelfcheck({
      rootDir: emptyRoot,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [emptySkills],
      strict: true,
    });

    assert.equal(report.ok, true);
    assert.equal(report.summary.warn, 0);
    assert.equal(report.summary.error, 0);
    assert.ok(report.checks.some((c) => c.code === 'CORE-1001' && c.severity === 'OK'));
    assert.ok(report.checks.some((c) => c.code === 'CORE-1003' && c.severity === 'OK'));
    assert.ok(report.checks.some((c) => c.code === 'CORE-2001' && c.severity === 'INFO'));
    assert.ok(report.checks.some((c) => c.code === 'CORE-2004' && c.severity === 'INFO'));
    assert.ok(report.checks.some((c) => c.code === 'CORE-3002' && c.severity === 'INFO'));
    // Read-only proof: data/memory must not be created, legacy DB must remain
    assert.equal(fs.existsSync(path.join(emptyRoot, 'data', 'memory')), false);
    assert.equal(fs.existsSync(legacyDb), true);

    // Non-symlink blocked skill -> WARN -> fails --strict
    const badRoot = makeTempDir('agy-v3-sc-bad-');
    const badSkills = makeTempDir('agy-v3-sc-badskills-');
    writeSkill(badSkills, 'Bad_Slug', '---\nname: Bad\n---\nInvalid slug.\n');
    const strictFail = runSelfcheck({
      rootDir: badRoot,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [badSkills],
      strict: true,
    });
    assert.equal(strictFail.ok, false);
    assert.ok(strictFail.checks.some((c) => c.code === 'CORE-3003' && c.severity === 'WARN'));

    // WAL sidecar proof: cleanly closed WAL DB must not get -wal/-shm when checked read-only
    const walRoot = makeTempDir('agy-v3-sc-wal-');
    const store = new MemoryStore({ rootDir: walRoot });
    store.save({
      title: 'Clean WAL check lesson',
      content: 'Root cause: WAL readOnly creates sidecars.\nFix: use immutable=1 when no active WAL.',
      tags: ['sqlite', 'wal'],
      verified: true,
    });
    store.close();
    const memDir = path.join(walRoot, 'data', 'memory');
    const beforeFiles = fs.readdirSync(memDir).sort();
    assert.equal(beforeFiles.includes('index.sqlite-wal'), false);
    assert.equal(beforeFiles.includes('index.sqlite-shm'), false);

    const walCheck = runSelfcheck({
      rootDir: walRoot,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [makeTempDir('agy-v3-sc-none-')],
      strict: true,
    });
    assert.equal(walCheck.ok, true);
    assert.ok(walCheck.checks.some((c) => c.code === 'CORE-2002' && c.severity === 'OK'));
    const afterFiles = fs.readdirSync(memDir).sort();
    assert.deepEqual(afterFiles, beforeFiles);

    // CLI selfcheck --strict --json with <USER_HOME> masking
    const fakeHome = makeTempDir('agy-v3-sc-home-');
    const homeWalRoot = path.join(fakeHome, 'wal-proj');
    fs.cpSync(walRoot, homeWalRoot, { recursive: true });
    const cliRes = runCli(
      [
        'selfcheck',
        '--root',
        homeWalRoot,
        '--config',
        EXAMPLE_CONFIG,
        '--skills-root',
        emptySkills,
        '--strict',
        '--json',
      ],
      { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    );
    assert.equal(cliRes.status, 0);
    assert.equal(cliRes.stderr, '');
    assert.equal(cliRes.stdout.toLowerCase().includes(fakeHome.toLowerCase()), false);
    assert.ok(cliRes.stdout.includes(USER_HOME_TOKEN));
  });

  it('learning record supports created, content-hash duplicate, distinct slug collision, and fail-closed secrets', () => {
    const root = makeTempDir('agy-v3-learn-');
    const store = new MemoryStore({ rootDir: root });
    try {
      const r1 = store.save({
        title: 'Normalize query tokens',
        content: 'Root cause: raw quotes break FTS5.\nFix: wrap tokens safely and verify.',
        tags: ['sqlite', 'fts5'],
        verified: true,
      });
      assert.equal(r1.saved, true);
      assert.equal(r1.status, 'created');

      // Different title, different whitespace/casing, same normalized content -> duplicate
      const rDup = store.save({
        title: 'Completely different title',
        content: '  root cause:  raw quotes break fts5.\r\n\nfix: wrap tokens safely and verify.  ',
        tags: ['sqlite'],
        verified: true,
      });
      assert.equal(rDup.saved, false);
      assert.equal(rDup.status, 'duplicate');
      if (!rDup.saved && rDup.status === 'duplicate') {
        assert.equal(rDup.duplicateOf.id, r1.entry.id);
      }

      // Same title, different content -> creates distinct suffixed entry (no blind overwrite)
      const rSameTitle = store.save({
        title: 'Normalize query tokens',
        content: 'Root cause: special punctuation fails FTS5.\nFix: fallback to SQL LIKE cleanly.',
        tags: ['sqlite', 'like'],
        verified: true,
      });
      assert.equal(rSameTitle.saved, true);
      assert.equal(rSameTitle.status, 'created');
      assert.notEqual(rSameTitle.entry.id, r1.entry.id);
      assert.equal(store.list().length, 2);

      // Secret leak -> fail-closed SafetyError
      assert.throws(
        () =>
          store.save({
            title: 'Should block secret',
            content: 'Root cause: secret=ghp_FakeSecretToken1234567890abcd leaked.',
            verified: true,
          }),
        SafetyError,
      );
      assert.equal(store.list().length, 2);
    } finally {
      store.close();
    }

    // CLI learning record + fail-closed exit 21
    const cliRoot = makeTempDir('agy-v3-learn-cli-');
    const c1 = runCli([
      'learning',
      'record',
      '--root',
      cliRoot,
      '--title',
      'CLI learning entry',
      '--content',
      'Root cause: manual drift.\nFix: run learning sync to rebuild FTS5.',
      '--tags',
      'cli,memory',
      '--verified',
      '--json',
    ]);
    assert.equal(c1.status, 0);
    const j1 = JSON.parse(c1.stdout) as { saved: boolean; status: string };
    assert.equal(j1.saved, true);
    assert.equal(j1.status, 'created');

    const c2 = runCli([
      'learning',
      'record',
      '--root',
      cliRoot,
      '--title',
      'Another title same body',
      '--content',
      'root cause: manual drift.\nfix: run learning sync to rebuild fts5.',
      '--verified',
      '--json',
    ]);
    assert.equal(c2.status, 0);
    const j2 = JSON.parse(c2.stdout) as { saved: boolean; status: string };
    assert.equal(j2.saved, false);
    assert.equal(j2.status, 'duplicate');

    const cLeak = runCli([
      'learning',
      'record',
      '--root',
      cliRoot,
      '--title',
      'Secret lesson',
      '--content',
      'Root cause: sk-clilearningsecret1234567890abcd leaked.',
      '--verified',
      '--json',
    ]);
    assert.equal(cLeak.status, 21);
    const jLeak = JSON.parse(cLeak.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(jLeak.ok, false);
    assert.equal(jLeak.error.code, 'SAFETY_BLOCKED');
  });

  it('learning sync --check detects drift read-only and learning sync rebuilds FTS5', () => {
    const root = makeTempDir('agy-v3-sync-');
    const memDir = path.join(root, 'data', 'memory');
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(
      path.join(memDir, 'drift-lesson.md'),
      [
        '---',
        'id: "drift-lesson"',
        'title: "Drift lesson"',
        'tags: ["sync", "fts5"]',
        'importance: 0.9',
        'verified: true',
        'source: "test"',
        'createdAt: "2026-12-19T00:00:00.000Z"',
        'updatedAt: "2026-12-19T00:00:00.000Z"',
        '---',
        '',
        'Root cause: markdown added directly.\nFix: rebuild index.',
        '',
      ].join('\n'),
      'utf8',
    );

    const checkRes = runCli(['learning', 'sync', '--check', '--root', root, '--json']);
    assert.equal(checkRes.status, 1);
    const checkJson = JSON.parse(checkRes.stdout) as {
      ok: boolean;
      inSync: boolean;
      rebuilt: boolean;
      missingInIndex: string[];
    };
    assert.equal(checkJson.ok, false);
    assert.equal(checkJson.inSync, false);
    assert.equal(checkJson.rebuilt, false);
    assert.deepEqual(checkJson.missingInIndex, ['drift-lesson']);
    assert.equal(fs.existsSync(path.join(memDir, 'index.sqlite')), false);

    const rebuildRes = runCli(['learning', 'sync', '--root', root, '--json']);
    assert.equal(rebuildRes.status, 0);
    const rebuildJson = JSON.parse(rebuildRes.stdout) as {
      ok: boolean;
      rebuilt: boolean;
      indexedCount: number;
    };
    assert.equal(rebuildJson.ok, true);
    assert.equal(rebuildJson.rebuilt, true);
    assert.equal(rebuildJson.indexedCount, 1);

    const postCheck = inspectMemoryDriftReadOnly({ rootDir: root });
    assert.equal(postCheck.inSync, true);
    assert.equal(postCheck.indexCount, 1);
    assert.equal(postCheck.ftsCount, 1);

    const cleanCheckCli = runCli(['learning', 'sync', '--check', '--root', root, '--json']);
    assert.equal(cleanCheckCli.status, 0);
  });

  it('insight reports missing telemetry cleanly (no writes) and aggregates --events JSONL + breaker.sqlite', () => {
    const emptyRoot = makeTempDir('agy-v3-ins-empty-');
    const emptySkills = makeTempDir('agy-v3-ins-skills-');
    const noTel = buildInsight({
      rootDir: emptyRoot,
      configPath: EXAMPLE_CONFIG,
      skillRoots: [emptySkills],
    });
    assert.equal(noTel.ok, true);
    assert.equal(noTel.dataSources.telemetryAvailable, false);
    assert.ok(noTel.insights.some((i) => i.code === 'INSIGHT-TELEMETRY-MISSING'));
    assert.equal(fs.existsSync(path.join(emptyRoot, 'data')), false);

    // Fixture with --events JSONL (including malformed line) + breaker.sqlite OPEN group
    // Place telRoot inside a dedicated synthetic HOME so <USER_HOME> redaction is verified
    // deterministically even when the repo itself lives outside the OS user's home directory.
    const fakeHome = makeTempDir('agy-v3-ins-home-');
    const telRoot = path.join(fakeHome, 'project');
    fs.mkdirSync(telRoot, { recursive: true });
    const eventsPath = path.join(telRoot, 'events.jsonl');
    fs.writeFileSync(
      eventsPath,
      [
        JSON.stringify({ groupId: 'grp-a', status: 200, latencyMs: 120 }),
        JSON.stringify({ groupId: 'grp-a', status: 429, latencyMs: 240, error: 'rate limit' }),
        JSON.stringify({ groupId: 'grp-b', ok: false, failureKind: 'quota_exhausted', isFallback: true }),
        '{not-valid-json',
      ].join('\n'),
      'utf8',
    );
    const breakerDbPath = path.join(telRoot, 'data', 'breaker.sqlite');
    const breaker = new GroupCircuitBreaker({ dbPath: breakerDbPath });
    breaker.recordQuotaExhausted('grp-a', 'quota hit');
    breaker.close();

    const cliRes = runCli(
      [
        'insight',
        '--root',
        telRoot,
        '--config',
        EXAMPLE_CONFIG,
        '--skills-root',
        emptySkills,
        '--breaker-db',
        breakerDbPath,
        '--events',
        eventsPath,
        '--json',
      ],
      { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
    );
    assert.equal(cliRes.status, 0);
    assert.equal(cliRes.stderr, '');
    assert.equal(cliRes.stdout.toLowerCase().includes(fakeHome.toLowerCase()), false);
    assert.ok(cliRes.stdout.includes(USER_HOME_TOKEN));

    const parsed = JSON.parse(cliRes.stdout) as {
      ok: boolean;
      dataSources: { telemetryAvailable: boolean };
      events: {
        parsedEvents: number;
        invalidLines: number;
        errorCount: number;
        rateLimit429Count: number;
        quotaExhaustedCount: number;
        fallbackCount: number;
        avgLatencyMs: number;
      };
      insights: Array<{ code: string }>;
    };
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dataSources.telemetryAvailable, true);
    assert.equal(parsed.events.parsedEvents, 3);
    assert.equal(parsed.events.invalidLines, 1);
    assert.equal(parsed.events.errorCount, 2);
    assert.equal(parsed.events.rateLimit429Count, 1);
    assert.equal(parsed.events.quotaExhaustedCount, 1);
    assert.equal(parsed.events.fallbackCount, 1);
    assert.equal(parsed.events.avgLatencyMs, 180);
    assert.ok(parsed.insights.some((i) => i.code === 'INSIGHT-BREAKER-STATE'));
    assert.ok(parsed.insights.some((i) => i.code === 'INSIGHT-TELEMETRY-QUOTA'));
    assert.ok(parsed.insights.some((i) => i.code === 'INSIGHT-TELEMETRY-429'));
    assert.ok(parsed.insights.some((i) => i.code === 'INSIGHT-EVENTS-INVALID-LINES'));

    // Sensitive --events path blocked (fail-closed exit 21)
    const sensPath = path.join(telRoot, '.env');
    const sensRes = runCli(['insight', '--events', sensPath, '--json']);
    assert.equal(sensRes.status, 21);
    const sensJson = JSON.parse(sensRes.stdout) as { ok: boolean; error: { code: string } };
    assert.equal(sensJson.ok, false);
    assert.equal(sensJson.error.code, 'SAFETY_BLOCKED');
  });
});
