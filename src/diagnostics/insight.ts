import fs from 'node:fs';
import path from 'node:path';
import {
  getActiveGroupModels,
  isGroupRoutable,
  loadRoutingConfigFile,
  resolveDefaultConfigPath,
  TIER_NAMES,
  type RoutingConfig,
} from '../config/index.ts';
import { inspectMemoryDriftReadOnly } from '../memory/index.ts';
import {
  isSensitivePath,
  redactDiagnosticUnknown,
  SafetyError,
} from '../safety/index.ts';
import { resolveSkillAllowedDirs, SkillLoader } from '../skill-loader/index.ts';
import {
  getDefaultDiagnosticSkillRoots,
  isSymlinkEscapeReason,
  readBreakerRowsReadOnly,
  type DiagnosticSeverity,
} from './selfcheck.ts';

export interface InsightItem {
  code: string;
  severity: DiagnosticSeverity;
  category: 'telemetry' | 'routing' | 'breaker' | 'memory' | 'skills' | 'hygiene';
  message: string;
  recommendation?: string;
  details?: Record<string, unknown>;
}

export interface InsightEventsSummary {
  path: string;
  parsedEvents: number;
  invalidLines: number;
  errorCount: number;
  rateLimit429Count: number;
  quotaExhaustedCount: number;
  fallbackCount: number;
  latencySamples: number;
  avgLatencyMs: number | null;
  byGroup: Record<
    string,
    {
      total: number;
      errors: number;
      rateLimit429: number;
      quotaExhausted: number;
      fallbacks: number;
    }
  >;
}

export interface InsightReport {
  ok: true;
  generatedAt: string;
  projectRoot: string;
  configPath: string;
  dataSources: {
    routingConfig: string;
    memoryCorpus: boolean;
    skillsScan: boolean;
    legacyIndexSqlite: boolean;
    breakerDb: { exists: boolean; path: string; rowCount: number; error?: string };
    eventsJsonl: { provided: boolean; exists: boolean; path?: string };
    telemetryAvailable: boolean;
  };
  routing: {
    usingExampleConfig: boolean;
    groupCount: number;
    enabledGroupCount: number;
    disabledGroups: string[];
    sharedPrimaryTiers: Array<{ primaryTarget: string; tiers: string[] }>;
    singleGroupNoFallbackTiers: string[];
  };
  memory: {
    markdownCount: number;
    activeCount: number;
    archivedCount: number;
    supersededCount: number;
    promotedCount: number;
    lockedCount: number;
    shadowedLockedIds: string[];
    verifiedCount: number;
    unverifiedCount: number;
    duplicateGroupCount: number;
    inSync: boolean;
    latestUpdatedAt: string | null;
    topTags: Array<{ tag: string; count: number }>;
  };
  skills: {
    loadedCount: number;
    symlinkBlockedCount: number;
    otherBlockedCount: number;
  };
  events?: InsightEventsSummary;
  insights: InsightItem[];
}

export interface InsightOptions {
  rootDir: string;
  configPath?: string;
  skillRoots?: readonly string[];
  skillAllowedDirs?: readonly string[];
  breakerDbPath?: string;
  eventsPath?: string;
  homeDir?: string;
}

function summarizeEventsJsonl(eventsPath: string): InsightEventsSummary {
  const raw = fs.readFileSync(eventsPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  let parsedEvents = 0;
  let invalidLines = 0;
  let errorCount = 0;
  let rateLimit429Count = 0;
  let quotaExhaustedCount = 0;
  let fallbackCount = 0;
  let latencySum = 0;
  let latencySamples = 0;
  const byGroup: InsightEventsSummary['byGroup'] = {};

  for (const line of lines) {
    let evt: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line) as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        invalidLines += 1;
        continue;
      }
      evt = parsed as Record<string, unknown>;
    } catch {
      invalidLines += 1;
      continue;
    }

    parsedEvents += 1;
    const groupId =
      typeof evt.groupId === 'string' && evt.groupId.trim()
        ? evt.groupId.trim()
        : typeof evt.group === 'string' && evt.group.trim()
          ? evt.group.trim()
          : 'unknown';

    if (!byGroup[groupId]) {
      byGroup[groupId] = {
        total: 0,
        errors: 0,
        rateLimit429: 0,
        quotaExhausted: 0,
        fallbacks: 0,
      };
    }
    const bucket = byGroup[groupId];
    bucket.total += 1;

    const status = typeof evt.status === 'number' ? evt.status : undefined;
    const eventType = typeof evt.type === 'string' ? evt.type.toLowerCase() : '';
    const errorText = typeof evt.error === 'string' ? evt.error.toLowerCase() : '';
    const failureKind = typeof evt.failureKind === 'string' ? evt.failureKind.toLowerCase() : '';

    const is429 =
      status === 429 ||
      eventType.includes('429') ||
      eventType.includes('rate_limit') ||
      failureKind === 'rate_limit_429' ||
      errorText.includes('429');
    const isQuota =
      eventType.includes('quota') ||
      failureKind === 'quota_exhausted' ||
      errorText.includes('quota');
    const isFallback =
      evt.isFallback === true ||
      evt.fallback === true ||
      eventType.includes('fallback');
    const isError =
      is429 ||
      isQuota ||
      evt.ok === false ||
      (status !== undefined && status >= 400) ||
      eventType.includes('error') ||
      Boolean(evt.error);

    if (is429) {
      rateLimit429Count += 1;
      bucket.rateLimit429 += 1;
    }
    if (isQuota) {
      quotaExhaustedCount += 1;
      bucket.quotaExhausted += 1;
    }
    if (isFallback) {
      fallbackCount += 1;
      bucket.fallbacks += 1;
    }
    if (isError) {
      errorCount += 1;
      bucket.errors += 1;
    }

    if (typeof evt.latencyMs === 'number' && Number.isFinite(evt.latencyMs) && evt.latencyMs >= 0) {
      latencySum += evt.latencyMs;
      latencySamples += 1;
    }
  }

  return {
    path: eventsPath,
    parsedEvents,
    invalidLines,
    errorCount,
    rateLimit429Count,
    quotaExhaustedCount,
    fallbackCount,
    latencySamples,
    avgLatencyMs:
      latencySamples > 0 ? Math.round((latencySum / latencySamples) * 100) / 100 : null,
    byGroup,
  };
}

export function buildInsight(opts: InsightOptions): InsightReport {
  const rootDir = path.resolve(opts.rootDir);
  const configPath = path.resolve(opts.configPath ?? resolveDefaultConfigPath(rootDir));
  const usingExampleConfig =
    path.basename(configPath).toLowerCase() === 'routing.example.json';
  const breakerDbPath = path.resolve(
    opts.breakerDbPath ?? path.join(rootDir, 'data', 'breaker.sqlite'),
  );
  const resolvedEventsPath = opts.eventsPath ? path.resolve(opts.eventsPath) : undefined;

  if (resolvedEventsPath && isSensitivePath(resolvedEventsPath)) {
    throw new SafetyError(`Refusing to read sensitive events path: ${resolvedEventsPath}`);
  }

  const insights: InsightItem[] = [];

  // Routing config analysis (dynamic only; zero hardcoded model names)
  let config: RoutingConfig | null = null;
  let groupCount = 0;
  let enabledGroupCount = 0;
  const disabledGroups: string[] = [];
  const sharedPrimaryTiers: Array<{ primaryTarget: string; tiers: string[] }> = [];
  const singleGroupNoFallbackTiers: string[] = [];

  try {
    config = loadRoutingConfigFile(configPath);
    const groups = Object.values(config.groups);
    groupCount = groups.length;
    enabledGroupCount = groups.filter((g) => isGroupRoutable(g)).length;
    for (const g of groups) {
      if (!isGroupRoutable(g)) disabledGroups.push(g.id);
    }

    const primaryMap = new Map<string, string[]>();
    for (const tier of TIER_NAMES) {
      const routeSpec = config.tiers[tier];
      const enabledInTier = routeSpec.groups.filter((gid) => {
        const g = config?.groups[gid];
        return Boolean(g && isGroupRoutable(g));
      });
      if (enabledInTier.length <= 1 && routeSpec.fallbackTiers.length === 0) {
        singleGroupNoFallbackTiers.push(tier);
      }
      const primaryGroupId = enabledInTier[0];
      if (primaryGroupId) {
        const primaryGroup = config.groups[primaryGroupId];
        const activeModels = getActiveGroupModels(primaryGroup);
        const primaryModel = activeModels.includes(primaryGroup.defaultModel)
          ? primaryGroup.defaultModel
          : activeModels[0] ?? primaryGroup.defaultModel;
        const key = `${primaryGroupId}:${primaryModel}`;
        const list = primaryMap.get(key) ?? [];
        list.push(tier);
        primaryMap.set(key, list);
      }
    }
    for (const [primaryTarget, tiers] of primaryMap.entries()) {
      if (tiers.length > 1) {
        sharedPrimaryTiers.push({ primaryTarget, tiers });
      }
    }

    if (usingExampleConfig) {
      insights.push({
        code: 'INSIGHT-CONFIG-EXAMPLE',
        severity: 'INFO',
        category: 'routing',
        message: 'Active routing uses routing.example.json (no config/routing.local.json override).',
        recommendation: 'Create config/routing.local.json only if you need local routing overrides.',
      });
    }
    if (sharedPrimaryTiers.length > 0) {
      insights.push({
        code: 'INSIGHT-ROUTING-SHARED-PRIMARY',
        severity: 'INFO',
        category: 'routing',
        message: `Multiple tiers share the same primary group/defaultModel (${sharedPrimaryTiers.map((s) => `${s.tiers.join('+')}->${s.primaryTarget}`).join('; ')}).`,
        recommendation: 'Verify tier separation if you want lower tiers to prefer lower-cost groups.',
      });
    }
    if (disabledGroups.length > 0) {
      insights.push({
        code: 'INSIGHT-ROUTING-DISABLED-GROUPS',
        severity: 'INFO',
        category: 'routing',
        message: `Disabled model group(s): ${disabledGroups.join(', ')}.`,
      });
    }
    if (singleGroupNoFallbackTiers.length > 0) {
      insights.push({
        code: 'INSIGHT-ROUTING-NO-FALLBACK',
        severity: 'WARN',
        category: 'routing',
        message: `Tier(s) with <=1 enabled group and no fallbackTiers: ${singleGroupNoFallbackTiers.join(', ')}.`,
        recommendation: 'Add a secondary group or fallbackTiers entry to improve resilience.',
      });
    }
  } catch (err) {
    insights.push({
      code: 'INSIGHT-CONFIG-ERROR',
      severity: 'ERROR',
      category: 'routing',
      message: `Failed to analyze routing config: ${err instanceof Error ? err.message : String(err)}`,
    });
  }

  // Memory corpus read-only analysis
  const drift = inspectMemoryDriftReadOnly({ rootDir });
  if (drift.markdownCount === 0) {
    insights.push({
      code: 'INSIGHT-MEMORY-EMPTY',
      severity: 'INFO',
      category: 'memory',
      message: 'Memory corpus contains 0 Markdown entries.',
    });
  }
  if (!drift.inSync) {
    insights.push({
      code: 'INSIGHT-MEMORY-DRIFT',
      severity: 'WARN',
      category: 'memory',
      message: `Memory FTS5 index is out of sync (missing=${drift.missingInIndex.length}, orphaned=${drift.orphanedInIndex.length}, stale=${drift.staleInIndex.length}).`,
      recommendation: 'Run `node bin/the-core.ts learning sync` to rebuild FTS5 from canonical Markdown.',
    });
  }
  if (drift.duplicateGroups.length > 0) {
    insights.push({
      code: 'INSIGHT-MEMORY-DUPLICATES',
      severity: 'WARN',
      category: 'memory',
      message: `Found ${drift.duplicateGroups.length} duplicate content-hash group(s) in memory corpus.`,
      recommendation: 'Review and consolidate duplicate Markdown entries manually.',
    });
  }
  if (drift.shadowedLockedIds.length > 0) {
    insights.push({
      code: 'INSIGHT-MEMORY-SHADOWED-LOCKED',
      severity: 'WARN',
      category: 'memory',
      message: `Found ${drift.shadowedLockedIds.length} unlocked Markdown file(s) shadowed by locked lessons: ${drift.shadowedLockedIds.join(', ')}.`,
      recommendation: 'Remove the stale unlocked Markdown copy in data/memory/ so only the locked lesson remains.',
    });
  }

  // Skills read-only analysis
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
  const symlinkBlockedCount = debugInfo.skills.filter(
    (s) => s.status === 'blocked' && isSymlinkEscapeReason(s.reason),
  ).length;
  const otherBlockedCount = debugInfo.skills.filter(
    (s) => (s.status === 'blocked' || s.status === 'error') && !isSymlinkEscapeReason(s.reason),
  ).length;

  if (symlinkBlockedCount > 0) {
    insights.push({
      code: 'INSIGHT-SKILLS-SYMLINK-BLOCKED',
      severity: 'INFO',
      category: 'skills',
      message: `${symlinkBlockedCount} symlink skill(s) remain blocked by default fail-closed policy.`,
    });
  }
  if (otherBlockedCount > 0) {
    insights.push({
      code: 'INSIGHT-SKILLS-OTHER-BLOCKED',
      severity: 'WARN',
      category: 'skills',
      message: `${otherBlockedCount} skill(s) were blocked or errored for non-symlink reasons.`,
    });
  }

  // Legacy DB hygiene
  const legacyIndexExists = fs.existsSync(path.join(rootDir, 'data', 'index.sqlite'));
  if (legacyIndexExists) {
    insights.push({
      code: 'INSIGHT-LEGACY-DB',
      severity: 'INFO',
      category: 'hygiene',
      message: 'Legacy v2 SQLite database data/index.sqlite is present (preserved, not modified).',
    });
  }

  // Optional breaker.sqlite read-only telemetry
  const breakerSnap = readBreakerRowsReadOnly(breakerDbPath);
  if (breakerSnap.error) {
    insights.push({
      code: 'INSIGHT-BREAKER-ERROR',
      severity: 'WARN',
      category: 'breaker',
      message: `Could not read breaker.sqlite: ${breakerSnap.error}`,
    });
  } else if (breakerSnap.exists) {
    const stressed = breakerSnap.rows.filter(
      (r) => r.state !== 'CLOSED' || r.open_strikes > 0,
    );
    for (const row of stressed) {
      insights.push({
        code: 'INSIGHT-BREAKER-STATE',
        severity: row.state === 'OPEN' ? 'WARN' : 'INFO',
        category: 'breaker',
        message: `Group "${row.group_id}" breaker state=${row.state} (openStrikes=${row.open_strikes}, failureCount=${row.failure_count}${row.failure_kind ? `, kind=${row.failure_kind}` : ''}).`,
      });
    }
  }

  // Optional --events JSONL read-only telemetry
  const eventsExists = Boolean(resolvedEventsPath && fs.existsSync(resolvedEventsPath));
  let eventsSummary: InsightEventsSummary | undefined;
  if (resolvedEventsPath && !eventsExists) {
    insights.push({
      code: 'INSIGHT-EVENTS-MISSING',
      severity: 'WARN',
      category: 'telemetry',
      message: `Specified --events file does not exist: ${resolvedEventsPath}`,
    });
  } else if (resolvedEventsPath && eventsExists) {
    eventsSummary = summarizeEventsJsonl(resolvedEventsPath);
    if (eventsSummary.invalidLines > 0) {
      insights.push({
        code: 'INSIGHT-EVENTS-INVALID-LINES',
        severity: 'WARN',
        category: 'telemetry',
        message: `Skipped ${eventsSummary.invalidLines} malformed line(s) in events JSONL.`,
      });
    }
    if (eventsSummary.quotaExhaustedCount > 0) {
      insights.push({
        code: 'INSIGHT-TELEMETRY-QUOTA',
        severity: 'WARN',
        category: 'telemetry',
        message: `Detected ${eventsSummary.quotaExhaustedCount} quota exhaustion event(s) across ${eventsSummary.parsedEvents} parsed event(s).`,
        recommendation: 'Review routing fallback order or pause high-cost workloads.',
      });
    }
    if (eventsSummary.rateLimit429Count > 0) {
      insights.push({
        code: 'INSIGHT-TELEMETRY-429',
        severity: 'WARN',
        category: 'telemetry',
        message: `Detected ${eventsSummary.rateLimit429Count} HTTP 429 rate-limit event(s).`,
        recommendation: 'Verify breaker cooldown policy and distribute load across secondary groups.',
      });
    }
    if (eventsSummary.fallbackCount > 0) {
      insights.push({
        code: 'INSIGHT-TELEMETRY-FALLBACK',
        severity: 'INFO',
        category: 'telemetry',
        message: `Recorded ${eventsSummary.fallbackCount} fallback routing event(s).`,
      });
    }
  }

  const telemetryAvailable = eventsExists || (breakerSnap.exists && !breakerSnap.error);
  if (!telemetryAvailable) {
    insights.push({
      code: 'INSIGHT-TELEMETRY-MISSING',
      severity: 'INFO',
      category: 'telemetry',
      message: 'No runtime telemetry collected (neither --events JSONL nor breaker.sqlite is present); no log file was created.',
      recommendation: 'Pass --events <path.jsonl> when offline logs are available, or enable persistent breaker SQLite in runtime callers.',
    });
  }

  const report: InsightReport = {
    ok: true,
    generatedAt: new Date().toISOString(),
    projectRoot: rootDir,
    configPath,
    dataSources: {
      routingConfig: configPath,
      memoryCorpus: drift.markdownDirExists,
      skillsScan: true,
      legacyIndexSqlite: legacyIndexExists,
      breakerDb: {
        exists: breakerSnap.exists,
        path: breakerDbPath,
        rowCount: breakerSnap.rows.length,
        ...(breakerSnap.error ? { error: breakerSnap.error } : {}),
      },
      eventsJsonl: {
        provided: Boolean(resolvedEventsPath),
        exists: eventsExists,
        ...(resolvedEventsPath ? { path: resolvedEventsPath } : {}),
      },
      telemetryAvailable,
    },
    routing: {
      usingExampleConfig,
      groupCount,
      enabledGroupCount,
      disabledGroups,
      sharedPrimaryTiers,
      singleGroupNoFallbackTiers,
    },
    memory: {
      markdownCount: drift.markdownCount,
      activeCount: drift.activeCount,
      archivedCount: drift.archivedCount,
      supersededCount: drift.supersededCount,
      promotedCount: drift.promotedCount,
      lockedCount: drift.lockedCount,
      shadowedLockedIds: drift.shadowedLockedIds,
      verifiedCount: drift.verifiedCount,
      unverifiedCount: drift.unverifiedCount,
      duplicateGroupCount: drift.duplicateGroups.length,
      inSync: drift.inSync,
      latestUpdatedAt: drift.latestUpdatedAt,
      topTags: drift.topTags,
    },
    skills: {
      loadedCount: debugInfo.loadedCount,
      symlinkBlockedCount,
      otherBlockedCount,
    },
    ...(eventsSummary ? { events: eventsSummary } : {}),
    insights,
  };

  return redactDiagnosticUnknown(report, opts.homeDir) as InsightReport;
}
