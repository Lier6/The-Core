import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  DynamicRouter,
  getDefaultRoutingConfigPath,
  GroupCircuitBreaker,
  MemoryStore,
  RoutingConfigStore,
  SkillLoader,
} from '../src/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('v3 Clean Architecture Integration & Hygiene', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('wires config, circuit-breaker, router, memory, and skill-loader end-to-end', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v3-e2e-'));
    tempDirs.push(root);

    const cfgStore = new RoutingConfigStore({ configPath: getDefaultRoutingConfigPath() });
    const breaker = new GroupCircuitBreaker({
      dbPath: path.join(root, 'breaker.sqlite'),
      policy: cfgStore.getConfig().breaker,
    });
    const router = new DynamicRouter({ configStore: cfgStore, breaker });
    const memory = new MemoryStore({ rootDir: root });

    const skillsDir = path.join(root, 'skills');
    fs.mkdirSync(path.join(skillsDir, 'e2e-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(skillsDir, 'e2e-skill', 'SKILL.md'),
      '---\nname: E2E Skill\ndescription: Smoke test\n---\nVerified instructions.\n',
      'utf8',
    );
    const skillLoader = new SkillLoader({ roots: [skillsDir], allowedBaseDirs: [skillsDir] });

    try {
      const route1 = router.route({ tier: 'high' });
      assert.equal(route1.groupId, 'heavy-high');

      router.reportQuotaExhausted('heavy-high', 'exhausted');
      const route2 = router.route({ tier: 'high' });
      assert.equal(route2.groupId, 'heavy-medium');

      const memSave = memory.save({
        title: 'Routing fallback lesson',
        content: 'Root cause: primary group quota exhausted.\nFix: route automatically switches to fallback group.',
        tags: ['router', 'breaker'],
        verified: true,
      });
      assert.equal(memSave.saved, true);
      assert.equal(memory.search('fallback group').hits.length, 1);

      const debug = skillLoader.getDebugInfo();
      assert.equal(debug.loadedCount, 1);
      assert.equal(debug.blockedCount, 0);
    } finally {
      memory.close();
      breaker.close();
      cfgStore.close();
    }
  });

  it('contains zero hardcoded model names anywhere inside src/ or bin/', () => {
    const modelNameRe = /\b(helium|neon|flash|hydro|hydrogen|carbon|gemini|claude|gpt|qwen|llama)\b/i;
    const files = [
      ...collectTsFiles(path.join(REPO_ROOT, 'src')),
      ...collectTsFiles(path.join(REPO_ROOT, 'bin')),
    ];
    assert.ok(files.length >= 10);

    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(REPO_ROOT, file);
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        // Exclude the literal '.gemini' filesystem config directory segment, not model IDs.
        const scrubbed = line.replace(/['"]\.gemini['"]/g, "'.config-dir'");
        if (modelNameRe.test(scrubbed)) {
          violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    assert.deepEqual(violations, [], `Hardcoded model names found:\n${violations.join('\n')}`);
  });

  it('enforces zero npm dependencies and complete .gitignore rules', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);

    const gitignoreLines = fs
      .readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));

    for (const rule of [
      '.env',
      '.env.*',
      '*.env',
      '!.env.example',
      '!*.env.example',
      '*.sqlite',
      'config/routing.local.json',
      'data/memory/*.sqlite',
      'data/breaker*.sqlite',
    ]) {
      assert.ok(gitignoreLines.includes(rule), `Missing .gitignore rule: ${rule}`);
    }
  });
});
