import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { SkillLoader, type SkillDebugInfo } from '../src/skill-loader/index.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

describe('Skill Loader (zero-dep, fail-closed permission gate & debug_info)', () => {
  const tempDirs: string[] = [];

  function makeTempDir(prefix = 'agy-v3-skill-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function writeSkill(root: string, slug: string, content: string): string {
    const dir = path.join(root, slug);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, content, 'utf8');
    return file;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('loads valid SKILL.md files and parses frontmatter with zero dependencies', () => {
    const skillsRoot = makeTempDir();
    writeSkill(
      skillsRoot,
      'clean-guide',
      `---\nname: Clean Guide\ndescription: "Minimal coding discipline"\n---\n\nKeep edits surgical.\n`,
    );

    const loader = new SkillLoader({
      roots: [skillsRoot],
      allowedBaseDirs: [skillsRoot],
    });
    const skills = loader.loadSkills();
    assert.equal(skills.length, 1);
    assert.equal(skills[0].slug, 'clean-guide');
    assert.equal(skills[0].name, 'Clean Guide');
    assert.equal(skills[0].description, 'Minimal coding discipline');
    assert.equal(skills[0].body, 'Keep edits surgical.');
    assert.equal(loader.loadSkill('clean-guide')?.slug, 'clean-guide');
    assert.equal(loader.loadSkill('../bad'), null);
  });

  it('enforces fail-closed permission gate and reports redacted diagnostics in debug_info', () => {
    const allowedBase = makeTempDir('agy-v3-allowed-');
    const outsideBase = makeTempDir('agy-v3-outside-');
    writeSkill(allowedBase, 'good-skill', '---\nname: Good\n---\nSafe body.');
    writeSkill(allowedBase, 'denied-skill', '---\nname: Denied\n---\nUnreadable.');
    const fakeSecret = 'sk-skillsecretvalue1234567890abcd';
    writeSkill(allowedBase, 'secret-skill', `---\nname: Leaky\n---\nKey=${fakeSecret}`);
    writeSkill(allowedBase, 'Bad_Slug', '---\nname: Invalid\n---\nBad slug.');

    const loader = new SkillLoader({
      roots: [allowedBase, outsideBase],
      allowedBaseDirs: [allowedBase],
      accessFn: (p) => {
        if (p.includes('denied-skill')) {
          const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
          err.code = 'EACCES';
          throw err;
        }
      },
    });

    const { skills, debugInfo } = loader.scan();
    assert.equal(skills.length, 1);
    assert.equal(skills[0].slug, 'good-skill');
    assert.equal(debugInfo.loadedCount, 1);
    assert.equal(debugInfo.blockedCount, 3);

    const outsideRootDiag = debugInfo.roots.find((r) => r.rootDir === path.resolve(outsideBase));
    assert.equal(outsideRootDiag?.allowed, false);

    const jsonDiag = JSON.stringify(debugInfo);
    assert.equal(jsonDiag.includes(fakeSecret), false);
    assert.equal(debugInfo.skills.find((s) => s.slug === 'denied-skill')?.status, 'blocked');
    assert.equal(debugInfo.skills.find((s) => s.slug === 'secret-skill')?.status, 'blocked');
    assert.equal(debugInfo.skills.find((s) => s.slug === 'Bad_Slug')?.status, 'blocked');
  });

  it('exposes valid JSON diagnostics via CLI skills debug-info', () => {
    const skillsRoot = makeTempDir();
    writeSkill(skillsRoot, 'cli-demo', '---\nname: CLI Demo\ndescription: Works\n---\nBody.');

    const rawOut = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'bin', 'the-core.ts'), 'skills', 'debug-info', '--root', skillsRoot, '--json'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(rawOut) as SkillDebugInfo;
    assert.equal(parsed.loadedCount, 1);
    assert.equal(parsed.blockedCount, 0);
    assert.equal(parsed.skills[0].slug, 'cli-demo');
    assert.equal(parsed.skills[0].status, 'loaded');
  });

  it('loads root and per-skill AGENTS.md alongside SKILL.md with offline mocks and fail-closed gates', () => {
    const skillsRoot = makeTempDir('agy-v3-agents-');
    const rootAgents = path.join(skillsRoot, 'AGENTS.md');
    fs.writeFileSync(rootAgents, 'placeholder', 'utf8');
    writeSkill(skillsRoot, 'dual-skill', 'placeholder');
    const dualAgents = path.join(skillsRoot, 'dual-skill', 'AGENTS.md');
    fs.writeFileSync(dualAgents, 'placeholder', 'utf8');
    const deniedAgents = path.join(skillsRoot, 'denied-guide', 'AGENTS.md');
    fs.mkdirSync(path.dirname(deniedAgents), { recursive: true });
    fs.writeFileSync(deniedAgents, 'placeholder', 'utf8');
    const secretAgents = path.join(skillsRoot, 'secret-guide', 'AGENTS.md');
    fs.mkdirSync(path.dirname(secretAgents), { recursive: true });
    fs.writeFileSync(secretAgents, 'placeholder', 'utf8');

    const fakeSecret = 'sk-agentssecretvalue1234567890abcd';
    const mockContents = new Map<string, string>([
      [
        path.resolve(rootAgents),
        '---\nname: Workspace Agents\ndescription: "Root guide"\n---\nFollow repo rules.\n',
      ],
      [
        path.resolve(skillsRoot, 'dual-skill', 'SKILL.md'),
        '---\nname: Dual Skill\ndescription: "Skill file"\n---\nDo skill work.\n',
      ],
      [
        path.resolve(dualAgents),
        '---\nname: Dual Agents\ndescription: "Parallel guide"\n---\nVerify offline.\n',
      ],
      [path.resolve(deniedAgents), 'Should not be read.'],
      [path.resolve(secretAgents), `Leak=${fakeSecret}`],
    ]);

    const loader = new SkillLoader({
      roots: [skillsRoot],
      allowedBaseDirs: [skillsRoot],
      accessFn: (p) => {
        if (p.includes('denied-guide')) {
          const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
          err.code = 'EACCES';
          throw err;
        }
      },
      readFileFn: (p) => {
        const hit = mockContents.get(path.resolve(p));
        if (hit === undefined) {
          throw new Error(`Unexpected mock read: ${p}`);
        }
        return hit;
      },
    });

    const { skills, debugInfo } = loader.scan();
    assert.equal(debugInfo.loadedCount, 3);
    assert.equal(debugInfo.blockedCount, 2);
    assert.equal(JSON.stringify(debugInfo).includes(fakeSecret), false);

    const rootGuide = skills.find((s) => s.slug === 'agents');
    assert.equal(rootGuide?.kind, 'agents');
    assert.equal(rootGuide?.name, 'Workspace Agents');

    const dualSkill = skills.find((s) => s.slug === 'dual-skill');
    assert.equal(dualSkill?.kind, 'skill');

    const dualGuide = skills.find((s) => s.slug === 'dual-skill-agents');
    assert.equal(dualGuide?.kind, 'agents');
    assert.equal(dualGuide?.body, 'Verify offline.');

    assert.equal(loader.loadAgentGuides().length, 2);
    assert.equal(debugInfo.skills.find((s) => s.slug === 'denied-guide')?.status, 'blocked');
    assert.equal(debugInfo.skills.find((s) => s.slug === 'secret-guide')?.status, 'blocked');
  });

  it('blocks external symlinks by default and allows opt-in via allowedSymlinkDirs, env, or routing config', () => {
    const skillsRoot = makeTempDir('agy-v3-sym-root-');
    const externalAllowed = makeTempDir('agy-v3-sym-ext-');
    const externalDenied = makeTempDir('agy-v3-sym-other-');

    writeSkill(
      externalAllowed,
      'ext-ok',
      '---\nname: External OK\ndescription: Opt-in symlink\n---\nAllowed body.\n',
    );
    writeSkill(
      externalDenied,
      'ext-no',
      '---\nname: External Denied\ndescription: Not allowed\n---\nBlocked body.\n',
    );

    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(
      path.join(externalAllowed, 'ext-ok'),
      path.join(skillsRoot, 'ext-ok'),
      linkType,
    );
    fs.symlinkSync(
      path.join(externalDenied, 'ext-no'),
      path.join(skillsRoot, 'ext-no'),
      linkType,
    );

    // 1. Default fail-closed: both external symlinks blocked
    const defaultLoader = new SkillLoader({
      roots: [skillsRoot],
      allowedBaseDirs: [skillsRoot],
    });
    const defaultScan = defaultLoader.scan();
    assert.equal(defaultScan.debugInfo.loadedCount, 0);
    assert.equal(defaultScan.debugInfo.blockedCount, 2);

    // 2. Direct allowedSymlinkDirs: only ext-ok loaded, ext-no stays blocked
    const optInLoader = new SkillLoader({
      roots: [skillsRoot],
      allowedBaseDirs: [skillsRoot],
      allowedSymlinkDirs: [externalAllowed],
    });
    const optInScan = optInLoader.scan();
    assert.equal(optInScan.debugInfo.loadedCount, 1);
    assert.equal(optInScan.debugInfo.blockedCount, 1);
    assert.equal(optInScan.skills[0].slug, 'ext-ok');

    // 3. CLI via THE_CORE_SKILL_ALLOWED_DIRS env var
    const envRaw = execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'bin', 'the-core.ts'), 'skills', 'debug-info', '--root', skillsRoot, '--json'],
      {
        encoding: 'utf8',
        env: { ...process.env, THE_CORE_SKILL_ALLOWED_DIRS: externalAllowed },
      },
    );
    const envDiag = JSON.parse(envRaw) as SkillDebugInfo;
    assert.equal(envDiag.loadedCount, 1);
    assert.equal(envDiag.blockedCount, 1);

    // 4. CLI via --config routing.local.json skills.allowedDirs
    const cfgDir = makeTempDir('agy-v3-sym-cfg-');
    const cfgPath = path.join(cfgDir, 'routing.local.json');
    const baseCfg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'config', 'routing.example.json'), 'utf8'),
    ) as Record<string, unknown>;
    baseCfg.skills = { allowedDirs: [externalAllowed] };
    fs.writeFileSync(cfgPath, JSON.stringify(baseCfg, null, 2), 'utf8');

    const cfgRaw = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'bin', 'the-core.ts'),
        'skills',
        'debug-info',
        '--root',
        skillsRoot,
        '--config',
        cfgPath,
        '--json',
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, THE_CORE_SKILL_ALLOWED_DIRS: '' },
      },
    );
    const cfgDiag = JSON.parse(cfgRaw) as SkillDebugInfo;
    assert.equal(cfgDiag.loadedCount, 1);
    assert.equal(cfgDiag.blockedCount, 1);
  });
});
