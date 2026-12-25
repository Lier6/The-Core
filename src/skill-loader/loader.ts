import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertNoSecretLeak,
  assertPathWithinRoot,
  isSensitivePath,
  redactSensitiveText,
  redactUnknown,
} from '../safety/guard.ts';

export type SkillDocKind = 'skill' | 'agents';

export interface SkillRecord {
  slug: string;
  name: string;
  description: string;
  kind: SkillDocKind;
  filePath: string;
  rootDir: string;
  body: string;
  frontmatter: Record<string, string>;
}

export interface SkillDiagnosticEntry {
  slug: string;
  filePath: string;
  kind?: SkillDocKind;
  status: 'loaded' | 'blocked' | 'error';
  reason?: string;
}

export interface SkillRootDiagnostic {
  rootDir: string;
  exists: boolean;
  allowed: boolean;
  readable: boolean;
  reason?: string;
}

export interface SkillDebugInfo {
  platform: NodeJS.Platform;
  roots: SkillRootDiagnostic[];
  loadedCount: number;
  blockedCount: number;
  skills: SkillDiagnosticEntry[];
  configWarnings: string[];
}

export interface SkillLoaderOptions {
  roots: readonly string[];
  allowedBaseDirs?: readonly string[];
  allowedSymlinkDirs?: readonly string[];
  maxSkillBytes?: number;
  accessFn?: (targetPath: string, mode?: number) => void;
  readFileFn?: (targetPath: string) => string;
}

const VALID_SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULT_MAX_SKILL_BYTES = 256 * 1024;

export function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed === '~') {
    return os.homedir();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

export function resolveSkillAllowedDirs(opts?: {
  configAllowedDirs?: readonly string[];
  envValue?: string;
}): string[] {
  const rawEntries: string[] = [];
  if (opts?.configAllowedDirs) {
    rawEntries.push(...opts.configAllowedDirs);
  }
  if (opts?.envValue) {
    rawEntries.push(...opts.envValue.split(path.delimiter));
  }

  const seen = new Set<string>();
  const resolvedList: string[] = [];
  for (const raw of rawEntries) {
    const expanded = expandHomePath(raw);
    if (!expanded) continue;
    const resolved = path.resolve(expanded);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      resolvedList.push(resolved);
    }
  }
  return resolvedList;
}

function parseSimpleFrontmatter(raw: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const frontmatter: Record<string, string> = {};
  let body = normalized.trim();

  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---\n', 4);
    if (endIdx !== -1) {
      const block = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 5).trim();
      for (const line of block.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx === -1) continue;
        const key = trimmed.slice(0, colonIdx).trim();
        let val = trimmed.slice(colonIdx + 1).trim();
        if (
          val.length >= 2 &&
          ((val.startsWith('"') && val.endsWith('"')) ||
            (val.startsWith("'") && val.endsWith("'")))
        ) {
          val = val.slice(1, -1);
        }
        if (key) {
          frontmatter[key] = val;
        }
      }
    }
  }

  return { frontmatter, body };
}

function isFilesystemRoot(resolvedPath: string): boolean {
  return path.dirname(resolvedPath) === resolvedPath;
}

/**
 * Zero-dependency SKILL.md and AGENTS.md loader with fail-closed permission gating,
 * symlink containment checks (with explicit opt-in expansion), secret scanning,
 * and structured debug_info.
 */
export class SkillLoader {
  private readonly roots: readonly string[];
  private readonly allowedBaseDirs?: readonly string[];
  private readonly allowedSymlinkDirs: readonly string[];
  private readonly maxSkillBytes: number;
  private readonly accessFn: (targetPath: string, mode?: number) => void;
  private readonly readFileFn: (targetPath: string) => string;

  constructor(opts: SkillLoaderOptions) {
    this.roots = [...opts.roots];
    this.allowedBaseDirs = opts.allowedBaseDirs
      ? opts.allowedBaseDirs.map((d) => path.resolve(expandHomePath(d)))
      : undefined;
    this.allowedSymlinkDirs = resolveSkillAllowedDirs({
      configAllowedDirs: opts.allowedSymlinkDirs,
    });
    this.maxSkillBytes = opts.maxSkillBytes ?? DEFAULT_MAX_SKILL_BYTES;
    this.accessFn = opts.accessFn ?? ((p, mode) => fs.accessSync(p, mode));
    this.readFileFn = opts.readFileFn ?? ((p) => fs.readFileSync(p, 'utf8'));
  }

  private getValidAllowedSymlinkDirs(configWarnings: string[]): string[] {
    const valid: string[] = [];
    for (const dir of this.allowedSymlinkDirs) {
      if (isFilesystemRoot(dir)) {
        configWarnings.push(`Ignored allowedSymlinkDir filesystem root: ${dir}`);
        continue;
      }
      if (isSensitivePath(dir)) {
        configWarnings.push(`Ignored sensitive allowedSymlinkDir: ${dir}`);
        continue;
      }
      valid.push(dir);
    }
    return valid;
  }

  private assertSkillFileContainment(
    rootDir: string,
    targetFile: string,
    validAllowedSymlinkDirs: readonly string[],
  ): void {
    try {
      assertPathWithinRoot(rootDir, targetFile, { resolveSymlinks: true });
      return;
    } catch (rootErr) {
      if (validAllowedSymlinkDirs.length > 0 && fs.existsSync(targetFile)) {
        const realTarget = fs.realpathSync(targetFile);
        if (isSensitivePath(realTarget)) {
          throw rootErr;
        }
        for (const allowedDir of validAllowedSymlinkDirs) {
          try {
            assertPathWithinRoot(allowedDir, realTarget, {
              resolveSymlinks: true,
              allowSameDir: false,
            });
            return;
          } catch {
            // Try next explicitly allowed symlink directory.
          }
        }
      }
      throw rootErr;
    }
  }

  private checkRootPermission(rawRoot: string): SkillRootDiagnostic {
    const trimmed = rawRoot.trim();
    if (!trimmed) {
      return {
        rootDir: rawRoot,
        exists: false,
        allowed: false,
        readable: false,
        reason: 'Skill root path is empty.',
      };
    }

    const resolved = path.resolve(trimmed);
    if (isFilesystemRoot(resolved)) {
      return {
        rootDir: resolved,
        exists: fs.existsSync(resolved),
        allowed: false,
        readable: false,
        reason: 'Skill root cannot be a filesystem root.',
      };
    }

    if (isSensitivePath(resolved)) {
      return {
        rootDir: resolved,
        exists: fs.existsSync(resolved),
        allowed: false,
        readable: false,
        reason: 'Skill root points to a sensitive path.',
      };
    }

    const exists = fs.existsSync(resolved);

    if (this.allowedBaseDirs) {
      let insideAllowed = false;
      for (const baseDir of this.allowedBaseDirs) {
        try {
          assertPathWithinRoot(baseDir, resolved, {
            resolveSymlinks: exists,
            allowSameDir: true,
          });
          insideAllowed = true;
          break;
        } catch {
          // Try next allowed base dir.
        }
      }
      if (!insideAllowed) {
        return {
          rootDir: resolved,
          exists,
          allowed: false,
          readable: false,
          reason: 'Skill root is outside allowedBaseDirs.',
        };
      }
    }

    if (!exists) {
      return {
        rootDir: resolved,
        exists: false,
        allowed: true,
        readable: false,
        reason: 'Skill root directory does not exist.',
      };
    }

    try {
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        return {
          rootDir: resolved,
          exists: true,
          allowed: false,
          readable: false,
          reason: 'Skill root is not a directory.',
        };
      }
    } catch (err) {
      return {
        rootDir: resolved,
        exists: true,
        allowed: false,
        readable: false,
        reason: redactSensitiveText(err instanceof Error ? err.message : String(err)),
      };
    }

    try {
      this.accessFn(resolved, fs.constants.R_OK);
    } catch (err) {
      return {
        rootDir: resolved,
        exists: true,
        allowed: true,
        readable: false,
        reason: redactSensitiveText(err instanceof Error ? err.message : String(err)),
      };
    }

    return {
      rootDir: resolved,
      exists: true,
      allowed: true,
      readable: true,
    };
  }

  private loadSingleDoc(opts: {
    slug: string;
    filePath: string;
    rootDir: string;
    kind: SkillDocKind;
    seenSlugs: Set<string>;
    skills: SkillRecord[];
    skillDiagnostics: SkillDiagnosticEntry[];
    configWarnings: string[];
    validAllowedSymlinkDirs: readonly string[];
  }): void {
    const {
      slug,
      filePath,
      rootDir,
      kind,
      seenSlugs,
      skills,
      skillDiagnostics,
      configWarnings,
      validAllowedSymlinkDirs,
    } = opts;
    const label = kind === 'agents' ? 'AGENTS.md' : 'SKILL.md';

    if (isSensitivePath(filePath)) {
      skillDiagnostics.push({
        slug,
        filePath,
        kind,
        status: 'blocked',
        reason: `${label} matches sensitive path policy.`,
      });
      return;
    }

    try {
      this.assertSkillFileContainment(rootDir, filePath, validAllowedSymlinkDirs);
    } catch (err) {
      skillDiagnostics.push({
        slug,
        filePath,
        kind,
        status: 'blocked',
        reason: redactSensitiveText(err instanceof Error ? err.message : String(err)),
      });
      return;
    }

    if (seenSlugs.has(slug)) {
      configWarnings.push(`Duplicate ${kind} slug "${slug}" ignored at ${filePath}.`);
      return;
    }

    try {
      this.accessFn(filePath, fs.constants.R_OK);
    } catch (err) {
      skillDiagnostics.push({
        slug,
        filePath,
        kind,
        status: 'blocked',
        reason: `Permission denied: ${redactSensitiveText(err instanceof Error ? err.message : String(err))}`,
      });
      return;
    }

    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) {
        skillDiagnostics.push({
          slug,
          filePath,
          kind,
          status: 'blocked',
          reason: `${label} is not a regular file.`,
        });
        return;
      }
      if (stat.size > this.maxSkillBytes) {
        skillDiagnostics.push({
          slug,
          filePath,
          kind,
          status: 'blocked',
          reason: `${label} exceeds maxSkillBytes (${stat.size} > ${this.maxSkillBytes}).`,
        });
        return;
      }

      const rawContent = this.readFileFn(filePath);
      assertNoSecretLeak(rawContent, `${kind}:${slug}`);
      const { frontmatter, body } = parseSimpleFrontmatter(rawContent);

      seenSlugs.add(slug);
      skills.push({
        slug,
        name: frontmatter.name?.trim() || (kind === 'agents' ? 'AGENTS' : slug),
        description: frontmatter.description?.trim() || '',
        kind,
        filePath,
        rootDir,
        body,
        frontmatter,
      });
      skillDiagnostics.push({
        slug,
        filePath,
        kind,
        status: 'loaded',
      });
    } catch (err) {
      const message = redactSensitiveText(err instanceof Error ? err.message : String(err));
      const isBlocked = err instanceof Error && err.name === 'SafetyError';
      skillDiagnostics.push({
        slug,
        filePath,
        kind,
        status: isBlocked ? 'blocked' : 'error',
        reason: message,
      });
    }
  }

  scan(): { skills: SkillRecord[]; debugInfo: SkillDebugInfo } {
    const rootDiagnostics: SkillRootDiagnostic[] = [];
    const skillDiagnostics: SkillDiagnosticEntry[] = [];
    const configWarnings: string[] = [];
    const skills: SkillRecord[] = [];
    const seenSlugs = new Set<string>();
    const validAllowedSymlinkDirs = this.getValidAllowedSymlinkDirs(configWarnings);

    if (this.roots.length === 0) {
      configWarnings.push('No skill roots configured.');
    }

    for (const rawRoot of this.roots) {
      const rootDiag = this.checkRootPermission(rawRoot);
      rootDiagnostics.push(rootDiag);
      if (!rootDiag.allowed || !rootDiag.exists || !rootDiag.readable) {
        continue;
      }

      const rootAgentsPath = path.join(rootDiag.rootDir, 'AGENTS.md');
      if (fs.existsSync(rootAgentsPath)) {
        this.loadSingleDoc({
          slug: 'agents',
          filePath: rootAgentsPath,
          rootDir: rootDiag.rootDir,
          kind: 'agents',
          seenSlugs,
          skills,
          skillDiagnostics,
          configWarnings,
          validAllowedSymlinkDirs,
        });
      }

      let dirEntries: fs.Dirent[];
      try {
        dirEntries = fs.readdirSync(rootDiag.rootDir, { withFileTypes: true });
      } catch (err) {
        rootDiag.readable = false;
        rootDiag.reason = redactSensitiveText(err instanceof Error ? err.message : String(err));
        continue;
      }

      for (const entry of dirEntries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const slug = entry.name;
        const skillPath = path.join(rootDiag.rootDir, slug, 'SKILL.md');
        const agentsPath = path.join(rootDiag.rootDir, slug, 'AGENTS.md');
        const hasSkill = fs.existsSync(skillPath);
        const hasAgents = fs.existsSync(agentsPath);

        if (!hasSkill && !hasAgents) {
          continue;
        }

        if (!VALID_SLUG_RE.test(slug)) {
          if (hasSkill) {
            skillDiagnostics.push({
              slug,
              filePath: skillPath,
              kind: 'skill',
              status: 'blocked',
              reason: `Invalid skill slug "${slug}" (expected lowercase alphanumeric with hyphens).`,
            });
          }
          if (hasAgents) {
            skillDiagnostics.push({
              slug,
              filePath: agentsPath,
              kind: 'agents',
              status: 'blocked',
              reason: `Invalid agents guide slug "${slug}" (expected lowercase alphanumeric with hyphens).`,
            });
          }
          continue;
        }

        if (hasSkill) {
          this.loadSingleDoc({
            slug,
            filePath: skillPath,
            rootDir: rootDiag.rootDir,
            kind: 'skill',
            seenSlugs,
            skills,
            skillDiagnostics,
            configWarnings,
            validAllowedSymlinkDirs,
          });
        }

        if (hasAgents) {
          this.loadSingleDoc({
            slug: hasSkill ? `${slug}-agents` : slug,
            filePath: agentsPath,
            rootDir: rootDiag.rootDir,
            kind: 'agents',
            seenSlugs,
            skills,
            skillDiagnostics,
            configWarnings,
            validAllowedSymlinkDirs,
          });
        }
      }
    }

    const blockedCount = skillDiagnostics.filter(
      (s) => s.status === 'blocked' || s.status === 'error',
    ).length;

    const rawDebugInfo: SkillDebugInfo = {
      platform: process.platform,
      roots: rootDiagnostics,
      loadedCount: skills.length,
      blockedCount,
      skills: skillDiagnostics,
      configWarnings,
    };

    return {
      skills,
      debugInfo: redactUnknown(rawDebugInfo) as SkillDebugInfo,
    };
  }

  loadSkills(): SkillRecord[] {
    return this.scan().skills;
  }

  loadAgentGuides(): SkillRecord[] {
    return this.scan().skills.filter((s) => s.kind === 'agents');
  }

  loadSkill(slug: string): SkillRecord | null {
    const trimmed = slug.trim();
    if (!VALID_SLUG_RE.test(trimmed)) {
      return null;
    }
    return this.scan().skills.find((s) => s.slug === trimmed) ?? null;
  }

  getDebugInfo(): SkillDebugInfo {
    return this.scan().debugInfo;
  }
}
