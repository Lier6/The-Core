import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../src/memory/store.ts';
import { maintainMemory, undoMaintenance } from '../src/memory/maintain.ts';

test('maintainMemory is a dry run by default and archives only stale unverified lessons', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-maintain-'));
  const store = new MemoryStore({ rootDir });
  try {
    const save = (title: string, verified: boolean) =>
      store.save({
        title,
        content: `${title}: always verify the build output before reporting that a deploy succeeded.`,
        tags: ['deploy', 'verify'],
        verified,
      });
    const loose = save('loose lesson', false);
    const solid = save('solid lesson', true);
    assert.ok(loose.saved && solid.saved);

    const later = Date.now() + 400 * 86_400_000;
    const dry = maintainMemory(store, { nowMs: later });
    assert.deepEqual(dry.actions.map((a) => [a.id, a.action]), [[loose.entry!.id, 'archive']]);
    assert.equal(store.list().length, 2);

    maintainMemory(store, { nowMs: later, apply: true });
    assert.deepEqual(store.list().map((e) => e.id), [solid.entry!.id]);

    const undo = undoMaintenance(store);
    assert.deepEqual(undo.restored.map((r) => r.id), [loose.entry!.id]);
    assert.equal(store.list().length, 2);
    assert.deepEqual(maintainMemory(store, { nowMs: later * 2, apply: true }).actions, [], 'a restored lesson stays');
    assert.equal(undoMaintenance(store).undone, false);
  } finally {
    store.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('undo restores merged duplicates and leaves lessons changed since then alone', () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-undo-'));
  let store = new MemoryStore({ rootDir });
  try {
    const content = 'Always verify the build output before reporting that a deploy succeeded.';
    const saved = store.save({ title: 'Verify deploys', content, tags: ['deploy'], verified: true });
    assert.ok(saved.saved);
    const first = saved.entry!;
    // save() refuses duplicates, so copies arrive the way they do in practice: as synced files.
    const raw = fs.readFileSync(path.join(store.markdownDir, `${first.id}.md`), 'utf8');
    for (const id of ['copy-a', 'copy-b']) {
      fs.writeFileSync(path.join(store.markdownDir, `${id}.md`), raw.replaceAll(first.id, id).replace('verified: true', 'verified: false'));
    }
    store.rebuildFromMarkdown();
    const res = maintainMemory(store, { apply: true });
    assert.deepEqual(res.actions.map((a) => [a.id, a.supersededBy]).sort(), [['copy-a', first.id], ['copy-b', first.id]]);
    assert.match(res.runId!, /^maint_/);
    store.archive('copy-b');

    store.close();
    store = new MemoryStore({ rootDir }); // the history survives a restart
    const undo = undoMaintenance(store);
    assert.deepEqual(undo.restored.map((r) => r.id), ['copy-a']);
    assert.deepEqual(undo.skipped.map((s) => [s.id, s.reason]), [['copy-b', 'changed']]);
    assert.equal(store.getById('copy-a')!.status, 'active');
    assert.equal(store.getById('copy-a')!.supersededBy, undefined);
    assert.equal(store.getById('copy-b')!.status, 'archived');
  } finally {
    store.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
