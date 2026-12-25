import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { MemoryStore, scoreImportance } from '../src/memory/index.ts';
import { SafetyError } from '../src/safety/index.ts';

describe('Memory Module (Markdown canonical + SQLite FTS5 safe fallback)', () => {
  const tempDirs: string[] = [];
  const stores: MemoryStore[] = [];

  function makeTempDir(prefix = 'agy-v3-mem-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()!.close();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('scores importance in [0,1], rejects low-importance noise, and writes canonical Markdown', () => {
    const low = scoreImportance({ title: 'hi', content: 'ok' });
    assert.ok(low.score >= 0 && low.score < 0.3);

    const high = scoreImportance({
      title: 'Fix SQLite FTS5 syntax error',
      content: 'Root cause: raw quotes in query.\nFix: wrap tokens and fallback to LIKE.\nVerify: node --test',
      tags: ['sqlite', 'fts5'],
      verified: true,
    });
    assert.ok(high.score >= 0.8 && high.score <= 1);

    const root = makeTempDir();
    const store = new MemoryStore({ rootDir: root });
    stores.push(store);

    const rejected = store.save({ title: 'hi', content: 'ok' });
    assert.equal(rejected.saved, false);
    assert.equal(store.list().length, 0);

    const saved = store.save({
      title: 'Fix SQLite FTS5 syntax error',
      content: 'Root cause: raw quotes in query.\nFix: wrap tokens and fallback to LIKE.\nVerify: node --test',
      tags: ['sqlite', 'fts5'],
      verified: true,
    });
    assert.equal(saved.saved, true);
    assert.ok(fs.existsSync(saved.filePath));
    const mdRaw = fs.readFileSync(saved.filePath, 'utf8');
    assert.match(mdRaw, /^---\n/);
    assert.match(mdRaw, /verified: true/);
  });

  it('handles hostile/special-char FTS5 queries safely without crashing and supports LIKE fallback', () => {
    const root = makeTempDir();
    const store = new MemoryStore({ rootDir: root });
    stores.push(store);

    store.save({
      title: 'C++ compiler flags for Windows',
      content: 'Root cause: missing -std=c++20 flag.\nFix: add compiler flag and verify build pass.',
      tags: ['cpp', 'windows'],
      verified: true,
    });
    store.save({
      title: 'Handle FTS5 operators AND OR NOT NEAR',
      content: 'Root cause: unescaped colon:star* broke MATCH.\nFix: quote every token safely.',
      tags: ['sqlite', 'fts5'],
      verified: true,
    });

    const hostileQueries = [
      '"unclosed quote',
      'foo:bar* (test) -bad +OR NOT NEAR',
      '*** ::: () [] {} \\',
      'C++',
      'AND OR NOT',
      '',
    ];
    for (const q of hostileQueries) {
      const res = store.search(q);
      assert.ok(Array.isArray(res.hits), `Expected safe array result for query: ${q}`);
    }

    const ftsHit = store.search('MATCH unescaped colon');
    assert.ok(ftsHit.hits.length >= 1);
    assert.ok(ftsHit.strategy === 'fts5' || ftsHit.strategy === 'fts5_or');

    const punctHit = store.search('*** ::: ()');
    assert.equal(punctHit.strategy, 'like_fallback');
    assert.equal(punctHit.hits.length, 0);

    // Substring special-char query finds C++ via fallback if FTS strips '+'
    const cppHit = store.search('c++20');
    assert.ok(cppHit.hits.length >= 1);
  });

  it('rebuilds the entire SQLite FTS5 index from canonical Markdown after deleting index.sqlite', () => {
    const root = makeTempDir();
    const store1 = new MemoryStore({ rootDir: root });

    const r1 = store1.save({
      id: 'lesson-alpha',
      title: 'Alpha routing fix',
      content: 'Root cause: stale cache.\nFix: atomic hot-reload verified on disk.',
      tags: ['router', 'config'],
      verified: true,
    });
    const r2 = store1.save({
      id: 'lesson-beta',
      title: 'Beta breaker fix',
      content: 'Root cause: quota merged with 429.\nFix: separate failureKind in circuit breaker.',
      tags: ['breaker', 'quota'],
      verified: true,
    });
    assert.equal(r1.saved, true);
    assert.equal(r2.saved, true);
    const indexPath = store1.indexPath;
    store1.close();

    // Simulate total loss of SQLite index
    fs.rmSync(indexPath, { force: true });
    fs.rmSync(`${indexPath}-wal`, { force: true });
    fs.rmSync(`${indexPath}-shm`, { force: true });
    assert.equal(fs.existsSync(indexPath), false);

    // Recreate store and rebuild solely from Markdown files
    const store2 = new MemoryStore({ rootDir: root });
    stores.push(store2);
    const rebuilt = store2.rebuildFromMarkdown();
    assert.equal(rebuilt.indexedCount, 2);
    assert.deepEqual(rebuilt.skippedFiles, []);

    const hit = store2.search('atomic hot-reload');
    assert.equal(hit.hits.length, 1);
    assert.equal(hit.hits[0].entry.id, 'lesson-alpha');
  });

  it('blocks secret leaks from being saved into Markdown or SQLite', () => {
    const root = makeTempDir();
    const store = new MemoryStore({ rootDir: root });
    stores.push(store);

    assert.throws(
      () =>
        store.save({
          title: 'Leaked key',
          content: 'Do not store ghp_FakeSecretToken1234567890abcd here',
          verified: true,
        }),
      SafetyError,
    );
    assert.equal(store.list().length, 0);
  });
});
