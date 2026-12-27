import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../src/memory/store.ts';
import { maintainMemory } from '../src/memory/maintain.ts';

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
  } finally {
    store.close();
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
