import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { inspectMemoryDriftReadOnly, MemoryStore } from '../src/memory/index.ts';
import { SafetyError } from '../src/safety/index.ts';

describe('Locked lessons', () => {
  it('refuses every rewrite path and keeps the lesson searchable after rebuild', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v3-lock-'));
    const store = new MemoryStore({ rootDir: root });
    try {
      const input = {
        title: 'Deploy before reporting fixed',
        content: 'Root cause: stale daemon. Fix: deploy, restart, verify the running copy.',
        tags: ['ops'],
        verified: true,
      };
      const first = store.save(input);
      assert.ok(first.saved);
      const id = first.entry.id;
      const locked = store.lock(id);
      const before = fs.readFileSync(locked.filePath, 'utf8');
      const changed = { ...input, content: 'Root cause: other. Fix: overwrite the old lesson text.' };

      assert.throws(() => store.save({ ...changed, id }), SafetyError);
      assert.throws(() => store.save({ ...changed, allowOverwrite: true }), SafetyError);
      assert.throws(() => store.reinforce(id), SafetyError);
      assert.throws(() => store.archive(id), SafetyError);
      assert.throws(() => store.supersede(id), SafetyError);
      assert.throws(() => store.promoteToSkill(id, 'ops-patterns'), SafetyError);
      assert.throws(() => store.lock(id), SafetyError);
      assert.equal(store.save({ ...input, reinforceOnDuplicate: true }).status, 'duplicate');

      const sameTitle = store.save(changed);
      assert.ok(sameTitle.saved);
      assert.notEqual(sameTitle.entry.id, id);
      assert.equal(fs.readFileSync(locked.filePath, 'utf8'), before);

      store.rebuildFromMarkdown();
      assert.ok(store.search('stale daemon').hits.some((h) => h.entry.id === id));
      assert.equal(inspectMemoryDriftReadOnly({ rootDir: root }).inSync, true);
    } finally {
      store.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
