import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveDefaultConfigPath,
  RoutingConfigStore,
  type TierName,
} from '../config/index.ts';
import { MemoryStore, type SearchStrategy } from '../memory/index.ts';
import { DynamicRouter, type RouteDecision } from '../router/index.ts';
import { redactUnknown } from '../safety/index.ts';
import {
  resolveSkillAllowedDirs,
  SkillLoader,
  type SkillDocKind,
} from '../skill-loader/index.ts';

export interface HandoffGitStatus {
  branch: string;
  headShort: string;
  dirtyCount: number;
  clean: boolean;
}

export interface HandoffMemoryHit {
  id: string;
  title: string;
  tags: string[];
  importance: number;
  effectiveScore?: number;
  scope?: string;
  verified: boolean;
  updatedAt: string;
  filePath: string;
}

export interface HandoffSkillSummary {
  slug: string;
  name: string;
  kind: SkillDocKind;
  filePath: string;
}

export interface HandoffPayload {
  ok: true;
  generatedAt: string;
  projectRoot: string;
  git: HandoffGitStatus | null;
  routing: {
    configPath: string;
    schemaVersion: number;
    configVersion: number;
    decision: RouteDecision;
  };
  memory: {
    totalCount: number;
    query: string;
    strategy: SearchStrategy;
    hits: HandoffMemoryHit[];
    omittedHits?: number;
  };
  skills: {
    loadedCount: number;
    blockedCount: number;
    loaded: HandoffSkillSummary[];
  };
  compact?: boolean;
  maxChars?: number;
  truncated?: boolean;
  omittedHits?: number;
  compactText: string;
}

export interface HandoffOptions {
  rootDir: string;
  configPath?: string;
  tier?: TierName;
  query?: string;
  scope?: string;
  limit?: number;
  compact?: boolean;
  maxChars?: number;
  skillRoots?: readonly string[];
  skillAllowedDirs?: readonly string[];
}

export function truncateText(
  text: string,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (maxChars <= 0) {
    return { text: '', truncated: text.length > 0 };
  }
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  if (maxChars <= 3) {
    return { text: text.slice(0, maxChars), truncated: true };
  }
  return { text: `${text.slice(0, maxChars - 3)}...`, truncated: true };
}

function readGitStatus(rootDir: string): HandoffGitStatus | null {
  try {
    const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: false,
    }).trim();
    if (inside !== 'true') return null;

    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: false,
    }).trim() || 'unknown';

    let headShort = '(unborn)';
    try {
      headShort = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        shell: false,
      }).trim() || '(unborn)';
    } catch {
      // Unborn HEAD.
    }

    const porcelain = execFileSync('git', ['status', '--porcelain'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      shell: false,
    });
    const dirtyLines = porcelain
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean);

    return {
      branch,
      headShort,
      dirtyCount: dirtyLines.length,
      clean: dirtyLines.length === 0,
    };
  } catch {
    return null;
  }
}

function getDefaultSkillRoots(): string[] {
  const homeDir = os.homedir();
  return [
    path.join(homeDir, '.gemini', 'config', 'skills'),
    path.join(homeDir, '.agents', 'skills'),
  ];
}

export function buildHandoff(opts: HandoffOptions): HandoffPayload {
  const rootDir = path.resolve(opts.rootDir);
  const configPath = path.resolve(opts.configPath ?? resolveDefaultConfigPath(rootDir));
  const tier: TierName = opts.tier ?? 'medium';
  const query = (opts.query ?? '').trim();
  const limit = Math.max(1, Math.min(50, opts.limit ?? 5));

  const configStore = new RoutingConfigStore({ configPath });
  const defaultIndexPath = path.join(rootDir, 'data', 'memory', 'index.sqlite');
  const hasDiskIndex = fs.existsSync(defaultIndexPath);
  const memoryStore = new MemoryStore({
    rootDir,
    ...(hasDiskIndex ? {} : { indexPath: ':memory:' }),
  });

  try {
    if (!hasDiskIndex) {
      memoryStore.rebuildFromMarkdown();
    }

    const cfg = configStore.getConfig();
    const router = new DynamicRouter({ configStore });
    const decision = router.route({ tier });

    const countRow = memoryStore
      .getDatabase()
      .prepare('SELECT COUNT(*) AS cnt FROM memory_entries')
      .get() as { cnt: number } | undefined;
    const totalCount = countRow?.cnt ?? 0;

    const searchResult = memoryStore.search(query, {
      limit,
      ...(opts.scope ? { scope: opts.scope } : {}),
    });
    const hits: HandoffMemoryHit[] = searchResult.hits.map((h) => ({
      id: h.entry.id,
      title: h.entry.title,
      tags: h.entry.tags,
      importance: h.entry.importance,
      ...(h.effectiveScore !== undefined ? { effectiveScore: h.effectiveScore } : {}),
      ...(h.entry.scope && h.entry.scope !== 'global' ? { scope: h.entry.scope } : {}),
      verified: h.entry.verified,
      updatedAt: h.entry.updatedAt,
      filePath: h.filePath,
    }));

    const skillRoots = opts.skillRoots
      ? opts.skillRoots.map((r) => path.resolve(r))
      : getDefaultSkillRoots();
    const allowedSymlinkDirs = resolveSkillAllowedDirs({
      configAllowedDirs: opts.skillAllowedDirs ?? cfg.skills?.allowedDirs,
      envValue: process.env.THE_CORE_SKILL_ALLOWED_DIRS,
    });
    const loader = new SkillLoader({
      roots: skillRoots,
      ...(opts.skillRoots ? { allowedBaseDirs: skillRoots } : {}),
      allowedSymlinkDirs,
    });
    const { skills, debugInfo } = loader.scan();
    const loaded: HandoffSkillSummary[] = skills.map((s) => ({
      slug: s.slug,
      name: s.name,
      kind: s.kind,
      filePath: s.filePath,
    }));

    const git = readGitStatus(rootDir);
    const gitLine = git
      ? `${git.branch}@${git.headShort} (${git.clean ? 'clean' : `${git.dirtyCount} dirty`})`
      : 'non-git';

    const rawCompactText = [
      `[HANDOFF — ${path.basename(rootDir)}]`,
      `1. Git: ${gitLine}`,
      `2. Route (${decision.effectiveTier}): group=${decision.groupId} model=${decision.modelId} provider=${decision.provider} cfgV=${configStore.getVersion()}`,
      `3. Memory: ${totalCount} entries (strategy=${searchResult.strategy}, shown=${hits.length}${query ? `, query="${query}"` : ''})`,
      ...hits.map((h) => `   - [${h.importance}] ${h.id}: ${h.title}`),
      `4. Skills/Guides: loaded=${debugInfo.loadedCount} blocked=${debugInfo.blockedCount}`,
    ].join('\n');

    const wantsCompact = Boolean(opts.compact || opts.maxChars !== undefined);
    const budget = wantsCompact ? Math.max(1, Math.floor(opts.maxChars ?? 1200)) : undefined;
    const bounded =
      budget !== undefined
        ? truncateText(rawCompactText, budget)
        : { text: rawCompactText, truncated: false };

    const payload: HandoffPayload = {
      ok: true,
      generatedAt: new Date().toISOString(),
      projectRoot: rootDir,
      git,
      routing: {
        configPath,
        schemaVersion: cfg.schemaVersion,
        configVersion: configStore.getVersion(),
        decision,
      },
      memory: {
        totalCount,
        query,
        strategy: searchResult.strategy,
        hits,
        ...(wantsCompact ? { omittedHits: 0 } : {}),
      },
      skills: {
        loadedCount: debugInfo.loadedCount,
        blockedCount: debugInfo.blockedCount,
        loaded,
      },
      ...(wantsCompact
        ? {
            compact: true,
            maxChars: budget,
            truncated: bounded.truncated,
            omittedHits: 0,
          }
        : {}),
      compactText: bounded.text,
    };

    return redactUnknown(payload) as HandoffPayload;
  } finally {
    memoryStore.close();
    configStore.close();
  }
}
