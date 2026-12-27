import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GroupCircuitBreaker,
  type BreakerState,
  type FailureKind,
} from '../circuit-breaker/index.ts';
import {
  loadRoutingConfigFile,
  resolveDefaultConfigPath,
  RoutingConfigStore,
  TIER_NAMES,
  type RoutingConfig,
  type TierName,
} from '../config/index.ts';
import {
  inspectMemoryDriftReadOnly,
  openSqliteReadOnlyNoSideEffects,
} from '../memory/index.ts';
import { DynamicRouter } from '../router/index.ts';
import {
  isSensitivePath,
  redactDiagnosticUnknown,
} from '../safety/index.ts';
import { resolveSkillAllowedDirs, SkillLoader } from '../skill-loader/index.ts';

export type DiagnosticSeverity = 'OK' | 'INFO' | 'WARN' | 'ERROR';

export interface SelfcheckItem {
  code: string;
  category: 'config' | 'routing' | 'breaker' | 'memory' | 'skills' | 'safety';
  severity: DiagnosticSeverity;
  message: string;
  details?: Record<string, unknown>;
}

export interface SelfcheckSummary {
  ok: number;
  info: number;
  warn: number;
  error: number;
}

export interface SelfcheckReport {
  ok: boolean;
  strict: boolean;
  checkedAt: string;
  projectRoot: string;
  configPath: string;
  usingExampleConfig: boolean;
  summary: SelfcheckSummary;
  checks: SelfcheckItem[];
}

export interface SelfcheckOptions {
  rootDir: string;
  configPath?: string;
  skillRoots?: readonly string[];
  skillAllowedDirs?: readonly string[];
  breakerDbPath?: string;
  strict?: boolean;
  homeDir?: string;
}

export interface ReadOnlyBreakerRow {
  group_id: string;
  state: BreakerState;
  failure_kind: FailureKind | null;
  failure_count: number;
  open_strikes: number;
  opened_at_ms: number | null;
  cooldown_ms: number;
  last_error: string | null;
}

export function getDefaultDiagnosticSkillRoots(homeDir?: string): string[] {
  const resolvedHome = homeDir ?? os.homedir();
  return [
    path.join(resolvedHome, '.gemini', 'config', 'skills'),
    path.join(resolvedHome, '.agents', 'skills'),
  ];
}

export function isSymlinkEscapeReason(reason?: string): boolean {
  return typeof reason === 'string' && reason.startsWith('Symlink escapes allowed root');
}

export function readBreakerRowsReadOnly(dbPath: string): {
  exists: boolean;
  rows: ReadOnlyBreakerRow[];
  error?: string;
} {
  if (!fs.existsSync(dbPath)) {
    return { exists: false, rows: [] };
  }
  let db: ReturnType<typeof openSqliteReadOnlyNoSideEffects> | undefined;
  try {
    db = openSqliteReadOnlyNoSideEffects(dbPath);
    const tableRow = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'group_circuit_breaker'",
      )
      .get() as { name: string } | undefined;
    if (!tableRow) {
      return { exists: true, rows: [] };
    }
    const rows = db
      .prepare(
        'SELECT group_id, state, failure_kind, failure_count, open_strikes, opened_at_ms, cooldown_ms, last_error FROM group_circuit_breaker',
      )
      .all() as unknown as ReadOnlyBreakerRow[];
    return { exists: true, rows };
  } catch (err) {
    return {
      exists: true,
      rows: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    db?.close();
  }
}

export function runSelfcheck(opts: SelfcheckOptions): SelfcheckReport {
  const rootDir = path.resolve(opts.rootDir);
  const strict = Boolean(opts.strict);
  const configPath = path.resolve(opts.configPath ?? resolveDefaultConfigPath(rootDir));
  const usingExampleConfig =
    path.basename(configPath).toLowerCase() === 'routing.example.json';
  const breakerDbPath = path.resolve(
    opts.breakerDbPath ?? path.join(rootDir, 'data', 'breaker.sqlite'),
  );
  const checks: SelfcheckItem[] = [];

  // CORE-1001: Routing config validation
  let config: RoutingConfig | null = null;
  let configStore: RoutingConfigStore | null = null;
  try {
    config = loadRoutingConfigFile(configPath);
    configStore = new RoutingConfigStore({ configPath, autoWatch: false });
    checks.push({
      code: 'CORE-1001',
      category: 'config',
      severity: 'OK',
      message: `Routing config v${config.schemaVersion} is valid (${Object.keys(config.groups).length} groups, ${TIER_NAMES.length} tiers).`,
      details: {
        schemaVersion: config.schemaVersion,
        groupCount: Object.keys(config.groups).length,
        tierCount: TIER_NAMES.length,
        configPath,
      },
    });
  } catch (err) {
    checks.push({
      code: 'CORE-1001',
      category: 'config',
      severity: 'ERROR',
      message: `Routing config validation failed: ${err instanceof Error ? err.message : String(err)}`,
      details: { configPath },
    });
  }

  // CORE-1002: Local routing override presence
  const localConfigPath = path.join(rootDir, 'config', 'routing.local.json');
  if (!usingExampleConfig && !opts.configPath) {
    checks.push({
      code: 'CORE-1002',
      category: 'config',
      severity: 'OK',
      message: 'Using local routing override config/routing.local.json.',
      details: { configPath },
    });
  } else if (usingExampleConfig && !fs.existsSync(localConfigPath)) {
    checks.push({
      code: 'CORE-1002',
      category: 'config',
      severity: 'INFO',
      message: 'config/routing.local.json is absent; falling back to routing.example.json.',
      details: { configPath },
    });
  } else {
    checks.push({
      code: 'CORE-1002',
      category: 'config',
      severity: 'OK',
      message: `Explicit routing config selected: ${path.basename(configPath)}.`,
      details: { configPath },
    });
  }

  // CORE-1004: Breaker state DB (strictly read-only if present)
  const breakerSnapshot = readBreakerRowsReadOnly(breakerDbPath);
  const openGroups: string[] = [];
  const halfOpenGroups: string[] = [];
  const nowMs = Date.now();
  if (!breakerSnapshot.exists) {
    checks.push({
      code: 'CORE-1004',
      category: 'breaker',
      severity: 'INFO',
      message: 'No persistent breaker SQLite database found (CLI uses in-memory breaker state).',
      details: { breakerDbPath, exists: false },
    });
  } else if (breakerSnapshot.error) {
    checks.push({
      code: 'CORE-1004',
      category: 'breaker',
      severity: 'ERROR',
      message: `Breaker SQLite database could not be read: ${breakerSnapshot.error}`,
      details: { breakerDbPath },
    });
  } else {
    for (const row of breakerSnapshot.rows) {
      if (row.state === 'OPEN') {
        const elapsed = row.opened_at_ms !== null ? Math.max(0, nowMs - row.opened_at_ms) : 0;
        if (row.opened_at_ms !== null && elapsed >= row.cooldown_ms) {
          halfOpenGroups.push(row.group_id);
        } else {
          openGroups.push(row.group_id);
        }
      } else if (row.state === 'HALF_OPEN') {
        halfOpenGroups.push(row.group_id);
      }
    }
    if (openGroups.length > 0) {
      checks.push({
        code: 'CORE-1004',
        category: 'breaker',
        severity: 'WARN',
        message: `Breaker DB has ${openGroups.length} OPEN group(s): ${openGroups.join(', ')}.`,
        details: { breakerDbPath, openGroups, halfOpenGroups, rowCount: breakerSnapshot.rows.length },
      });
    } else if (halfOpenGroups.length > 0) {
      checks.push({
        code: 'CORE-1004',
        category: 'breaker',
        severity: 'INFO',
        message: `Breaker DB has ${halfOpenGroups.length} HALF_OPEN group(s): ${halfOpenGroups.join(', ')}.`,
        details: { breakerDbPath, halfOpenGroups, rowCount: breakerSnapshot.rows.length },
      });
    } else {
      checks.push({
        code: 'CORE-1004',
        category: 'breaker',
        severity: 'OK',
        message: `Breaker DB healthy (${breakerSnapshot.rows.length} tracked group(s), all CLOSED).`,
        details: { breakerDbPath, rowCount: breakerSnapshot.rows.length },
      });
    }
  }

  // CORE-1003: Route resolution across all tiers
  if (config && configStore) {
    const memBreaker = new GroupCircuitBreaker({ policy: config.breaker });
    try {
      for (const row of breakerSnapshot.rows) {
        if (row.state === 'OPEN' && row.opened_at_ms !== null) {
          const remaining = row.cooldown_ms - Math.max(0, nowMs - row.opened_at_ms);
          if (remaining > 0) {
            memBreaker.recordQuotaExhausted(
              row.group_id,
              row.last_error ?? 'breaker open',
              remaining,
            );
          }
        }
      }
      const router = new DynamicRouter({
        configStore,
        breaker: memBreaker,
        autoReloadOnRoute: false,
      });
      const resolved: Partial<Record<TierName, { groupId: string; modelId: string; effectiveTier: TierName }>> = {};
      const routeErrors: string[] = [];
      for (const tier of TIER_NAMES) {
        try {
          const decision = router.route({ tier });
          resolved[tier] = {
            groupId: decision.groupId,
            modelId: decision.modelId,
            effectiveTier: decision.effectiveTier,
          };
        } catch (err) {
          routeErrors.push(`${tier}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (routeErrors.length > 0) {
        checks.push({
          code: 'CORE-1003',
          category: 'routing',
          severity: 'ERROR',
          message: `Route resolution failed for ${routeErrors.length} tier(s).`,
          details: { errors: routeErrors, resolved },
        });
      } else {
        checks.push({
          code: 'CORE-1003',
          category: 'routing',
          severity: 'OK',
          message: `All ${TIER_NAMES.length} tiers resolve to an eligible model group.`,
          details: { resolved },
        });
      }
    } finally {
      memBreaker.close();
      configStore.close();
    }
  } else {
    checks.push({
      code: 'CORE-1003',
      category: 'routing',
      severity: 'ERROR',
      message: 'Skipped route resolution because routing config is invalid.',
    });
  }

  // CORE-2001 / CORE-2002 / CORE-2003: Memory corpus, FTS5 drift, duplicates (read-only)
  const drift = inspectMemoryDriftReadOnly({ rootDir });
  if (!drift.markdownDirExists) {
    checks.push({
      code: 'CORE-2001',
      category: 'memory',
      severity: 'INFO',
      message: 'Memory directory data/memory does not exist (no directory was created).',
      details: { markdownDir: drift.markdownDir },
    });
  } else if (drift.secretLeakFiles.length > 0) {
    checks.push({
      code: 'CORE-2001',
      category: 'memory',
      severity: 'ERROR',
      message: `Secret leak detected in ${drift.secretLeakFiles.length} memory file(s).`,
      details: { files: drift.secretLeakFiles },
    });
  } else if (drift.invalidMarkdownFiles.length > 0) {
    checks.push({
      code: 'CORE-2001',
      category: 'memory',
      severity: 'WARN',
      message: `Invalid/unreadable memory Markdown file(s): ${drift.invalidMarkdownFiles.length}.`,
      details: { files: drift.invalidMarkdownFiles },
    });
  } else {
    checks.push({
      code: 'CORE-2001',
      category: 'memory',
      severity: 'OK',
      message: `Memory corpus healthy (${drift.markdownCount} Markdown entries, ${drift.verifiedCount} verified${drift.lockedCount > 0 ? `, ${drift.lockedCount} locked` : ''}).`,
      details: {
        markdownCount: drift.markdownCount,
        verifiedCount: drift.verifiedCount,
        unverifiedCount: drift.unverifiedCount,
        lockedCount: drift.lockedCount,
      },
    });
  }

  if (drift.indexError) {
    checks.push({
      code: 'CORE-2002',
      category: 'memory',
      severity: 'ERROR',
      message: `FTS5 index could not be inspected read-only: ${drift.indexError}`,
      details: { indexPath: drift.indexPath },
    });
  } else if (!drift.indexExists && drift.markdownCount === 0) {
    checks.push({
      code: 'CORE-2002',
      category: 'memory',
      severity: 'INFO',
      message: 'FTS5 index is absent and there are 0 Markdown entries.',
      details: { indexPath: drift.indexPath },
    });
  } else if (!drift.indexExists && drift.markdownCount > 0) {
    checks.push({
      code: 'CORE-2002',
      category: 'memory',
      severity: 'WARN',
      message: `FTS5 index is missing for ${drift.markdownCount} Markdown entries (run learning sync).`,
      details: {
        indexPath: drift.indexPath,
        missingInIndex: drift.missingInIndex,
      },
    });
  } else if (
    drift.missingInIndex.length > 0 ||
    drift.orphanedInIndex.length > 0 ||
    drift.staleInIndex.length > 0 ||
    drift.ftsCountMismatch
  ) {
    checks.push({
      code: 'CORE-2002',
      category: 'memory',
      severity: 'WARN',
      message: `Memory FTS5 drift detected (missing=${drift.missingInIndex.length}, orphaned=${drift.orphanedInIndex.length}, stale=${drift.staleInIndex.length}, ftsMismatch=${drift.ftsCountMismatch}).`,
      details: {
        markdownCount: drift.markdownCount,
        indexCount: drift.indexCount,
        ftsCount: drift.ftsCount,
        missingInIndex: drift.missingInIndex,
        orphanedInIndex: drift.orphanedInIndex,
        staleInIndex: drift.staleInIndex,
        ftsCountMismatch: drift.ftsCountMismatch,
      },
    });
  } else {
    checks.push({
      code: 'CORE-2002',
      category: 'memory',
      severity: 'OK',
      message: `Memory FTS5 index is in sync (${drift.indexCount} entries, ${drift.ftsCount} FTS rows).`,
      details: {
        markdownCount: drift.markdownCount,
        indexCount: drift.indexCount,
        ftsCount: drift.ftsCount,
      },
    });
  }

  if (drift.duplicateGroups.length > 0) {
    checks.push({
      code: 'CORE-2003',
      category: 'memory',
      severity: 'WARN',
      message: `Detected ${drift.duplicateGroups.length} duplicate content group(s) in Markdown memory.`,
      details: {
        duplicateGroupCount: drift.duplicateGroups.length,
        groups: drift.duplicateGroups,
      },
    });
  } else {
    checks.push({
      code: 'CORE-2003',
      category: 'memory',
      severity: 'OK',
      message: 'No duplicate memory content hashes detected.',
    });
  }

  // CORE-2004: Legacy v2 SQLite DB hygiene (INFO only; never deleted)
  const legacyDbPath = path.join(rootDir, 'data', 'index.sqlite');
  if (fs.existsSync(legacyDbPath)) {
    let sizeBytes = 0;
    try {
      sizeBytes = fs.statSync(legacyDbPath).size;
    } catch {
      sizeBytes = 0;
    }
    checks.push({
      code: 'CORE-2004',
      category: 'memory',
      severity: 'INFO',
      message: 'Legacy v2 SQLite file data/index.sqlite exists and is preserved without deletion.',
      details: { path: legacyDbPath, sizeBytes },
    });
  } else {
    checks.push({
      code: 'CORE-2004',
      category: 'memory',
      severity: 'OK',
      message: 'No legacy v2 data/index.sqlite file present.',
    });
  }

  // CORE-2005: Shadowed unlocked files sharing an ID with a locked lesson
  if (drift.shadowedLockedIds.length > 0) {
    checks.push({
      code: 'CORE-2005',
      category: 'memory',
      severity: 'WARN',
      message: `Detected ${drift.shadowedLockedIds.length} unlocked memory file(s) shadowed by locked lessons: ${drift.shadowedLockedIds.join(', ')}.`,
      details: { shadowedLockedIds: drift.shadowedLockedIds },
    });
  }

  // CORE-3001..CORE-3004: Skills scan & symlink policy
  const skillRoots = opts.skillRoots
    ? opts.skillRoots.map((r) => path.resolve(r))
    : getDefaultDiagnosticSkillRoots(opts.homeDir);
  const allowedSymlinkDirs = resolveSkillAllowedDirs({
    configAllowedDirs: opts.skillAllowedDirs ?? config?.skills?.allowedDirs,
    envValue: process.env.THE_CORE_SKILL_ALLOWED_DIRS,
  });
  const loader = new SkillLoader({
    roots: skillRoots,
    ...(opts.skillRoots ? { allowedBaseDirs: skillRoots } : {}),
    allowedSymlinkDirs,
  });
  const { debugInfo } = loader.scan();
  const symlinkBlocked = debugInfo.skills.filter(
    (s) => s.status === 'blocked' && isSymlinkEscapeReason(s.reason),
  );
  const otherBlocked = debugInfo.skills.filter(
    (s) => (s.status === 'blocked' || s.status === 'error') && !isSymlinkEscapeReason(s.reason),
  );

  checks.push({
    code: 'CORE-3001',
    category: 'skills',
    severity: 'OK',
    message: `Skills scan complete (loaded=${debugInfo.loadedCount}, symlinkBlocked=${symlinkBlocked.length}, otherBlocked=${otherBlocked.length}).`,
    details: {
      loadedCount: debugInfo.loadedCount,
      symlinkBlockedCount: symlinkBlocked.length,
      otherBlockedCount: otherBlocked.length,
      roots: debugInfo.roots,
    },
  });

  if (symlinkBlocked.length > 0) {
    checks.push({
      code: 'CORE-3002',
      category: 'skills',
      severity: 'INFO',
      message: `${symlinkBlocked.length} symlink skill(s) blocked by default policy (INFO; does not fail --strict).`,
      details: {
        skills: symlinkBlocked.map((s) => ({ slug: s.slug, filePath: s.filePath, reason: s.reason })),
      },
    });
  }

  if (otherBlocked.length > 0) {
    checks.push({
      code: 'CORE-3003',
      category: 'skills',
      severity: 'WARN',
      message: `${otherBlocked.length} skill(s) blocked or errored for non-symlink reasons.`,
      details: {
        skills: otherBlocked.map((s) => ({
          slug: s.slug,
          filePath: s.filePath,
          status: s.status,
          reason: s.reason,
        })),
      },
    });
  }

  if (debugInfo.configWarnings.length > 0) {
    checks.push({
      code: 'CORE-3004',
      category: 'skills',
      severity: 'WARN',
      message: `Skill loader emitted ${debugInfo.configWarnings.length} warning(s).`,
      details: { warnings: debugInfo.configWarnings },
    });
  }

  // CORE-3005: Top-level sensitive file hygiene
  const sensitiveFiles: string[] = [];
  if (fs.existsSync(rootDir)) {
    try {
      for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        if (!entry.isFile()) continue;
        if (isSensitivePath(entry.name)) {
          sensitiveFiles.push(entry.name);
        }
      }
    } catch {
      // Ignore unreadable root dir entries for hygiene check.
    }
  }
  if (sensitiveFiles.length > 0) {
    checks.push({
      code: 'CORE-3005',
      category: 'safety',
      severity: 'WARN',
      message: `Found ${sensitiveFiles.length} sensitive file(s) at project root.`,
      details: { files: sensitiveFiles },
    });
  } else {
    checks.push({
      code: 'CORE-3005',
      category: 'safety',
      severity: 'OK',
      message: 'No top-level sensitive files detected at project root.',
    });
  }

  const summary: SelfcheckSummary = { ok: 0, info: 0, warn: 0, error: 0 };
  for (const item of checks) {
    if (item.severity === 'OK') summary.ok += 1;
    else if (item.severity === 'INFO') summary.info += 1;
    else if (item.severity === 'WARN') summary.warn += 1;
    else summary.error += 1;
  }

  const ok = summary.error === 0 && (!strict || summary.warn === 0);

  const report: SelfcheckReport = {
    ok,
    strict,
    checkedAt: new Date().toISOString(),
    projectRoot: rootDir,
    configPath,
    usingExampleConfig,
    summary,
    checks,
  };

  return redactDiagnosticUnknown(report, opts.homeDir) as SelfcheckReport;
}
