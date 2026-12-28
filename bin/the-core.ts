import fs from 'node:fs';
import { DEFAULT_STALE_DAYS, maintainMemory, undoMaintenance } from '../src/memory/maintain.ts';
import os from 'node:os';
import path from 'node:path';
import { GroupCircuitBreaker } from '../src/circuit-breaker/index.ts';
import {
  CAPABILITY_MODES,
  ConfigValidationError,
  DEFAULT_CAPABILITY_MODE,
  loadRoutingConfigFile,
  resolveDefaultConfigPath,
  RoutingConfigStore,
  TIER_NAMES,
  type CapabilityMode,
  type TierName,
} from '../src/config/index.ts';
import { buildInsight, runSelfcheck } from '../src/diagnostics/index.ts';
import { buildHandoff, truncateText } from '../src/handoff/builder.ts';
import { inspectMemoryDriftReadOnly, MemoryStore } from '../src/memory/index.ts';
import {
  classifyPromptForTier,
  DynamicRouter,
  planLoadDecomposition,
  RouterExhaustedError,
  type AutoRouteClassification,
  type LoadDecompositionPlan,
} from '../src/router/index.ts';
import {
  isSensitivePath,
  redactDiagnosticText,
  redactDiagnosticUnknown,
  SafetyError,
} from '../src/safety/index.ts';
import {
  loadRadarConfigFile,
  resolveDefaultRadarConfigPath,
  scanHotRepos,
  type RadarLang,
} from '../src/radar/index.ts';
import {
  decideSkillCandidate,
  listSkillCandidates,
  proposeSkillCandidates,
  resolveSkillAllowedDirs,
  SkillLoader,
  type SkillCandidateLang,
  type SkillCandidateStatus,
} from '../src/skill-loader/index.ts';

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

class CliUsageError extends Error {
  readonly code = 'INVALID_USAGE' as const;

  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

function emitJsonError(err: unknown): number {
  let code = 'CLI_ERROR';
  let exitCode = 1;
  let details: string[] | undefined;
  let extra: Record<string, unknown> = {};

  if (err instanceof SafetyError) {
    code = 'SAFETY_BLOCKED';
    exitCode = 21;
  } else if (err instanceof ConfigValidationError) {
    code = 'CONFIG_INVALID';
    exitCode = 2;
    details = err.errors.map((e) => redactDiagnosticText(e));
  } else if (err instanceof RouterExhaustedError) {
    code = err.code;
    exitCode = 1;
    extra = {
      tier: err.tier,
      retryAfterMs: err.retryAfterMs,
      attemptedGroups: [...err.attemptedGroups],
      excludedGroups: [...err.excludedGroups],
    };
  } else if (err instanceof CliUsageError) {
    code = 'INVALID_USAGE';
    exitCode = 1;
  }

  const rawMsg = err instanceof Error ? err.message : String(err);
  const envelope = redactDiagnosticUnknown({
    ok: false,
    error: {
      code,
      message: rawMsg,
      ...(details ? { details } : {}),
      ...extra,
    },
  });
  console.log(JSON.stringify(envelope, null, 2));
  return exitCode;
}

function printHelp(): void {
  console.log(`the-core v3 CLI (zero dependencies)

Usage:
  node bin/the-core.ts config validate [--config <path>] [--json]
  node bin/the-core.ts route <fast|low|medium|high> [--config <path>] [--breaker-db <path>] [--exclude-groups <g1,g2,...>] [--exclude-models <m1,m2,...>] [--capabilities <c1,c2,...>] [--capability-mode <tier_first|capability_first>] [--provider <p>] [--provider-headroom <p=percent,...>] [--model <m>] [--profile <id>] [--dry-run] [--json]
  node bin/the-core.ts route auto (--prompt <text> | --stdin) [--config <path>] [--breaker-db <path>] [--exclude-groups <g1,g2,...>] [--exclude-models <m1,m2,...>] [--capabilities <c1,c2,...>] [--capability-mode <tier_first|capability_first>] [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider <p>] [--provider-headroom <p=percent,...>] [--model <m>] [--profile <id>] [--dry-run] [--json]
  node bin/the-core.ts route decompose (--prompt <text> | --stdin) [--json]
  node bin/the-core.ts memory add --title <title> --content <text> [--tags a,b] [--verified] [--root <dir>] [--json]
  node bin/the-core.ts memory search <query> [--root <dir>] [--limit <n>] [--include-archived|--include-history] [--compact] [--max-chars <n>] [--json]
  node bin/the-core.ts memory rebuild [--root <dir>] [--json]
  node bin/the-core.ts memory maintain [--apply | --undo] [--stale-days <n>] [--root <dir>] [--json]
  node bin/the-core.ts learning record --title <title> --content <text> [--tags a,b] [--verified] [--id <id>] [--source <src>] [--root <dir>] [--json]
  node bin/the-core.ts learning lock <id> [--id <id>] [--root <dir>] [--json]
  node bin/the-core.ts learning locked [--root <dir>] [--limit <n>] [--json]
  node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> [--id <id>] [--root <dir>] [--json]
  node bin/the-core.ts learning archive <id> [--id <id>] [--root <dir>] [--json]
  node bin/the-core.ts learning supersede <id> [--id <id>] [--by <replacement-id>|--superseded-by <replacement-id>] [--root <dir>] [--json]
  node bin/the-core.ts learning promote <id> --skill <slug> [--id <id>] [--root <dir>] [--json]
  node bin/the-core.ts learning sync [--check|--dry-run] [--root <dir>] [--json]
  node bin/the-core.ts skills list [--root <dir>] [--config <path>] [--json]
  node bin/the-core.ts skills debug-info [--root <dir>] [--config <path>] [--json]
  node bin/the-core.ts skills propose [--root <dir>] [--tag <tag>] [--lesson <id1,id2>] [--slug <slug>] [--min-lessons <n>] [--lang <vi|en>] [--dry-run] [--force] [--include-content] [--json]
  node bin/the-core.ts skills candidates [--status <pending|approved|rejected|all>] [--slug <slug>] [--include-content] [--root <dir>] [--json]
  node bin/the-core.ts skills approve <slug> [--by <actor>] [--installed-path <path>] [--note <text>] [--root <dir>] [--json]
  node bin/the-core.ts skills reject <slug> [--by <actor>] [--note <text>] [--root <dir>] [--json]
  node bin/the-core.ts handoff [--root <dir>] [--config <path>] [--skills-root <dir>] [--tier <fast|low|medium|high>] [--query <text>] [--limit <n>] [--compact] [--max-chars <n>] [--json]
  node bin/the-core.ts selfcheck [--root <dir>] [--config <path>] [--skills-root <dir>] [--breaker-db <path>] [--strict] [--json]
  node bin/the-core.ts insight [--root <dir>] [--config <path>] [--skills-root <dir>] [--breaker-db <path>] [--events <path>] [--json]
  node bin/the-core.ts radar config validate [--config <path>] [--root <dir>] [--json]
  node bin/the-core.ts radar scan [--config <path>] [--root <dir>] [--topic <id1,id2>] [--days <n>] [--limit <n>] [--min-stars <n>] [--lang <vi|en>] [--no-readme] [--include-seen] [--dry-run] [--no-state] [--fixture <path>] [--json]
  node bin/the-core.ts --help`);
}

function parsePositiveIntFlag(args: string[], flag: string): number | undefined {
  const raw = getFlagValue(args, flag);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new CliUsageError(`Flag ${flag} must be a positive integer.`);
  }
  return parsed;
}

function boundMemorySearchJson(
  payload: Record<string, unknown> & {
    hits: Array<{ entry: { title: string; content: string; [k: string]: unknown }; [k: string]: unknown }>;
    truncated: boolean;
    totalHits: number;
    shownHits: number;
    omittedHits: number;
  },
  maxChars: number,
): string {
  const budget = Math.max(1, Math.floor(maxChars));
  const totalHits = payload.hits.length;
  let remaining = budget;
  let truncated = false;
  const kept: typeof payload.hits = [];

  for (let i = 0; i < payload.hits.length; i++) {
    const hit = payload.hits[i];
    const content = typeof hit.entry.content === 'string' ? hit.entry.content : '';

    if (i === 0) {
      if (content.length > remaining) {
        const res = truncateText(content, remaining);
        hit.entry.content = res.text;
        truncated = truncated || res.truncated;
        remaining = Math.max(0, remaining - res.text.length);
      } else {
        remaining = Math.max(0, remaining - content.length);
      }
      kept.push(hit);
      continue;
    }

    if (content.length === 0) {
      kept.push(hit);
      continue;
    }

    if (remaining <= 3) {
      truncated = true;
      break;
    }

    if (content.length > remaining) {
      const res = truncateText(content, remaining);
      hit.entry.content = res.text;
      truncated = truncated || res.truncated;
      remaining = Math.max(0, remaining - res.text.length);
    } else {
      remaining = Math.max(0, remaining - content.length);
    }
    kept.push(hit);
  }

  payload.hits = kept;
  payload.totalHits = totalHits;
  payload.shownHits = kept.length;
  payload.omittedHits = Math.max(0, totalHits - kept.length);
  payload.truncated = truncated || payload.omittedHits > 0;
  return JSON.stringify(payload);
}

function boundHandoffJson(
  payload: ReturnType<typeof buildHandoff>,
  maxChars: number,
): string {
  const budget = Math.max(1, Math.floor(maxChars));
  const compactRes = truncateText(payload.compactText, budget);
  payload.compactText = compactRes.text;

  const originalHitCount = payload.memory.hits.length;
  let remaining = budget;
  let hitsTruncated = false;
  const keptHits: typeof payload.memory.hits = [];

  for (let i = 0; i < payload.memory.hits.length; i++) {
    const hit = payload.memory.hits[i];
    const title = typeof hit.title === 'string' ? hit.title : '';

    if (i === 0) {
      if (title.length > remaining) {
        const res = truncateText(title, remaining);
        hit.title = res.text;
        hitsTruncated = hitsTruncated || res.truncated;
        remaining = Math.max(0, remaining - res.text.length);
      } else {
        remaining = Math.max(0, remaining - title.length);
      }
      keptHits.push(hit);
      continue;
    }

    if (title.length === 0) {
      keptHits.push(hit);
      continue;
    }

    if (remaining <= 3) {
      hitsTruncated = true;
      break;
    }

    if (title.length > remaining) {
      const res = truncateText(title, remaining);
      hit.title = res.text;
      hitsTruncated = hitsTruncated || res.truncated;
      remaining = Math.max(0, remaining - res.text.length);
    } else {
      remaining = Math.max(0, remaining - title.length);
    }
    keptHits.push(hit);
  }

  const omittedHits = Math.max(0, originalHitCount - keptHits.length);
  payload.memory.hits = keptHits;
  payload.memory.omittedHits = omittedHits;
  payload.omittedHits = omittedHits;
  payload.compact = true;
  payload.maxChars = budget;
  payload.truncated = Boolean(
    payload.truncated || compactRes.truncated || hitsTruncated || omittedHits > 0,
  );
  return JSON.stringify(payload);
}

function getRepeatedCsvFlagValues(args: string[], flag: string): string[] {
  const seen = new Set<string>();
  const values: string[] = [];

  const pushCsv = (raw: string): void => {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      values.push(trimmed);
    }
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === flag) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new CliUsageError(`Flag ${flag} requires a value.`);
      }
      pushCsv(next);
      i++;
      continue;
    }
    if (arg.startsWith(`${flag}=`)) {
      const val = arg.slice(flag.length + 1);
      if (!val) {
        throw new CliUsageError(`Flag ${flag} requires a value.`);
      }
      pushCsv(val);
    }
  }
  return values;
}

function getFlagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === flag) {
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        throw new CliUsageError(`Flag ${flag} requires a value.`);
      }
      return next;
    }
    if (arg.startsWith(`${flag}=`)) {
      const val = arg.slice(flag.length + 1);
      if (!val) {
        throw new CliUsageError(`Flag ${flag} requires a value.`);
      }
      return val;
    }
  }
  return undefined;
}

function getDefaultSkillRoots(customRoot?: string): {
  roots: string[];
  allowedBaseDirs?: string[];
} {
  if (customRoot) {
    const resolved = path.resolve(customRoot);
    return {
      roots: [resolved],
      allowedBaseDirs: [resolved],
    };
  }
  const homeDir = os.homedir();
  return {
    roots: [
      path.join(homeDir, '.gemini', 'config', 'skills'),
      path.join(homeDir, '.agents', 'skills'),
    ],
  };
}

function loadOptionalConfigSkillAllowedDirs(configFlag?: string): string[] {
  const targetPath = configFlag ?? resolveDefaultConfigPath();
  if (!fs.existsSync(targetPath)) {
    return [];
  }
  const cfg = loadRoutingConfigFile(targetPath);
  return [...(cfg.skills?.allowedDirs ?? [])];
}

function cmdConfig(args: string[]): number {
  const sub = args[0];
  if (sub !== 'validate') {
    throw new CliUsageError('Usage: node bin/the-core.ts config validate [--config <path>] [--json]');
  }
  const rest = args.slice(1);
  const asJson = rest.includes('--json');
  const configPath = getFlagValue(rest, '--config') ?? resolveDefaultConfigPath();
  const resolvedPath = path.resolve(configPath);
  const cfg = loadRoutingConfigFile(resolvedPath);
  const groupKeys = Object.keys(cfg.groups);

  if (asJson) {
    console.log(
      JSON.stringify(
        redactDiagnosticUnknown({
          ok: true,
          schemaVersion: cfg.schemaVersion,
          configPath: resolvedPath,
          groupCount: groupKeys.length,
          tierCount: TIER_NAMES.length,
          groups: groupKeys,
          tiers: [...TIER_NAMES],
          skillAllowedDirs: [...(cfg.skills?.allowedDirs ?? [])],
        }),
        null,
        2,
      ),
    );
  } else {
    console.log(
      redactDiagnosticText(
        `OK: valid routing config v${cfg.schemaVersion} (${groupKeys.length} groups, ${TIER_NAMES.length} tiers) at ${resolvedPath}`,
      ),
    );
  }
  return 0;
}

function cmdRoute(args: string[]): number {
  const tierRaw = args[0];
  const isAuto = tierRaw === 'auto';
  const isDecompose = tierRaw === 'decompose';
  if (!tierRaw || (!isAuto && !isDecompose && !(TIER_NAMES as readonly string[]).includes(tierRaw))) {
    throw new CliUsageError(
      `Usage: node bin/the-core.ts route <${TIER_NAMES.join('|')}|auto|decompose> [--prompt <text> | --stdin] [--config <path>] [--breaker-db <path>] [--exclude-groups <g1,g2,...>] [--exclude-models <m1,m2,...>] [--capabilities <c1,c2,...>] [--capability-mode <tier_first|capability_first>] [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider <p>] [--provider-headroom <p=percent,...>] [--model <m>] [--profile <id>] [--dry-run] [--json]`,
    );
  }
  const rest = args.slice(1);
  const asJson = rest.includes('--json');

  if (isDecompose) {
    const promptFlag = getFlagValue(rest, '--prompt');
    const useStdin = rest.includes('--stdin');
    if (promptFlag !== undefined && useStdin) {
      throw new CliUsageError('route decompose accepts either --prompt or --stdin, not both.');
    }
    if (promptFlag === undefined && !useStdin) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts route decompose (--prompt <text> | --stdin) [--json]',
      );
    }
    const rawPrompt = useStdin ? fs.readFileSync(0, 'utf8') : promptFlag!;
    if (!rawPrompt.trim()) {
      throw new CliUsageError('route decompose prompt must be non-empty.');
    }
    const normalizedPrompt = rawPrompt.normalize('NFC');
    const classification = classifyPromptForTier(normalizedPrompt);
    const decomposition = planLoadDecomposition(normalizedPrompt, classification);
    if (asJson) {
      console.log(
        JSON.stringify(
          redactDiagnosticUnknown({
            ok: true,
            mode: 'decompose',
            classification,
            decomposition,
          }),
          null,
          2,
        ),
      );
    } else {
      console.log(
        `load=${decomposition.loadLevel} strategy=${decomposition.strategy} shouldDecompose=${decomposition.shouldDecompose} coordinatorTier=${decomposition.coordinatorTier} workerTier=${decomposition.workerTier} phases=${decomposition.phases.map((p) => `${p.id}:${p.tier}`).join('->')}`,
      );
      console.log(`note=${decomposition.quotaOptimizationNote}`);
    }
    return 0;
  }

  let tier: TierName;
  let classification: AutoRouteClassification | undefined;
  let decomposition: LoadDecompositionPlan | undefined;
  if (isAuto) {
    const promptFlag = getFlagValue(rest, '--prompt');
    const useStdin = rest.includes('--stdin');
    if (promptFlag !== undefined && useStdin) {
      throw new CliUsageError('route auto accepts either --prompt or --stdin, not both.');
    }
    if (promptFlag === undefined && !useStdin) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts route auto (--prompt <text> | --stdin) [--config <path>] [--breaker-db <path>] [--exclude-groups <g1,g2,...>] [--exclude-models <m1,m2,...>] [--capabilities <c1,c2,...>] [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider <p>] [--provider-headroom <p=percent,...>] [--model <m>] [--profile <id>] [--json]',
      );
    }
    const rawPrompt = useStdin ? fs.readFileSync(0, 'utf8') : promptFlag!;
    if (!rawPrompt.trim()) {
      throw new CliUsageError('route auto prompt must be non-empty.');
    }
    const parseTierFlag = (flag: string): TierName | undefined => {
      const raw = getFlagValue(rest, flag);
      if (raw === undefined) return undefined;
      const normalized = raw.trim().toLowerCase();
      if (!(TIER_NAMES as readonly string[]).includes(normalized)) {
        throw new CliUsageError(
          `Invalid ${flag} "${raw}". Expected one of: ${TIER_NAMES.join(', ')}.`,
        );
      }
      return normalized as TierName;
    };
    const minTier = parseTierFlag('--min-tier');
    const escalateAmbiguousTo = parseTierFlag('--escalate-ambiguous');
    const normalizedPrompt = rawPrompt.normalize('NFC');
    classification = classifyPromptForTier(normalizedPrompt, {
      ...(minTier ? { minTier } : {}),
      ...(escalateAmbiguousTo ? { escalateAmbiguousTo } : {}),
    });
    decomposition = planLoadDecomposition(normalizedPrompt, classification);
    tier = classification.recommendedTier;
  } else {
    tier = tierRaw as TierName;
  }
  const configPath = getFlagValue(rest, '--config') ?? resolveDefaultConfigPath();
  const breakerDbRaw = getFlagValue(rest, '--breaker-db');
  const excludeGroups = getRepeatedCsvFlagValues(rest, '--exclude-groups');
  const excludeModels = getRepeatedCsvFlagValues(rest, '--exclude-models');
  const explicitCapabilities = getRepeatedCsvFlagValues(rest, '--capabilities');
  const explicitPreferredCapabilities = getRepeatedCsvFlagValues(rest, '--preferred-capabilities');
  const capabilityModeFlagRaw = getFlagValue(rest, '--capability-mode');
  const capabilityModeEnvRaw = process.env.THE_CORE_CAPABILITY_MODE?.trim() || undefined;
  const parseCapabilityMode = (raw: string | undefined, source: string): CapabilityMode | undefined => {
    if (raw === undefined) return undefined;
    const normalized = raw.trim().toLowerCase();
    if (!(CAPABILITY_MODES as readonly string[]).includes(normalized)) {
      throw new CliUsageError(
        `Invalid ${source} "${raw}". Expected one of: ${CAPABILITY_MODES.join(', ')}.`,
      );
    }
    return normalized as CapabilityMode;
  };
  const cliCapabilityMode = parseCapabilityMode(capabilityModeFlagRaw, '--capability-mode');
  const envCapabilityMode = parseCapabilityMode(capabilityModeEnvRaw, 'THE_CORE_CAPABILITY_MODE');
  const dryRun = rest.includes('--dry-run');
  const preferredProvider = getFlagValue(rest, '--provider');
  const preferredModel = getFlagValue(rest, '--model');
  const profile = getFlagValue(rest, '--profile');

  const headroomPairs = getRepeatedCsvFlagValues(rest, '--provider-headroom').map((pair) => {
    const match = /^([\w.-]+)=(\d{1,3}(?:\.\d+)?)$/.exec(pair);
    if (!match || Number(match[2]) > 100) {
      throw new CliUsageError(`Invalid --provider-headroom "${pair}". Expected provider=percent, 0-100.`);
    }
    return [match[1]!, Number(match[2])] as const;
  });

  const store = new RoutingConfigStore({ configPath });
  let breaker: GroupCircuitBreaker | undefined;
  let breakerPersistence: {
    mode: 'sqlite' | 'memory';
    degraded: boolean;
    dbPath?: string;
    reason?: string;
  } = { mode: 'memory', degraded: false };

  try {
    const effectiveCapabilityMode: CapabilityMode =
      cliCapabilityMode ?? envCapabilityMode ?? store.getConfig().routing?.capabilityMode ?? DEFAULT_CAPABILITY_MODE;
    const inferredCapabilities =
      explicitCapabilities.length > 0
        ? explicitCapabilities
        : effectiveCapabilityMode === 'capability_first'
          ? classification?.taskKind === 'reasoning_arch'
            ? ['reasoning']
            : classification?.taskKind === 'code_agent' || classification?.taskKind === 'code_edit'
              ? ['code']
              : []
          : [];
    const effectivePreferredCapabilities =
      explicitPreferredCapabilities.length > 0
        ? explicitPreferredCapabilities
        : (classification?.preferredCapabilities ?? []);
    const policy = store.getConfig().breaker;
    if (breakerDbRaw !== undefined) {
      if (breakerDbRaw === ':memory:') {
        breaker = new GroupCircuitBreaker({ policy });
        breakerPersistence = { mode: 'memory', degraded: false };
      } else {
        const resolvedDbPath = path.resolve(breakerDbRaw);
        if (isSensitivePath(resolvedDbPath)) {
          throw new SafetyError(`Refusing to access breaker DB at sensitive path: ${resolvedDbPath}`);
        }
        if (!fs.existsSync(resolvedDbPath)) {
          breaker = new GroupCircuitBreaker({ policy });
          breakerPersistence = {
            mode: 'memory',
            degraded: true,
            dbPath: resolvedDbPath,
            reason: 'Breaker DB file does not exist; degraded to in-memory breaker.',
          };
        } else {
          let isFile = false;
          try {
            isFile = fs.statSync(resolvedDbPath).isFile();
          } catch {
            isFile = false;
          }
          if (!isFile) {
            breaker = new GroupCircuitBreaker({ policy });
            breakerPersistence = {
              mode: 'memory',
              degraded: true,
              dbPath: resolvedDbPath,
              reason: 'Breaker DB path is not a regular file; degraded to in-memory breaker.',
            };
          } else {
            try {
              breaker = new GroupCircuitBreaker({ dbPath: resolvedDbPath, policy });
              breakerPersistence = {
                mode: 'sqlite',
                degraded: false,
                dbPath: resolvedDbPath,
              };
            } catch (err) {
              breaker = new GroupCircuitBreaker({ policy });
              breakerPersistence = {
                mode: 'memory',
                degraded: true,
                dbPath: resolvedDbPath,
                reason: `Failed to open breaker DB; degraded to in-memory: ${redactDiagnosticText(err instanceof Error ? err.message : String(err))}`,
              };
            }
          }
        }
      }
    }

    const router = new DynamicRouter({
      configStore: store,
      ...(breaker ? { breaker } : {}),
    });
    const decision = router.route({
      tier,
      ...(preferredModel ? { preferredModel } : {}),
      ...(preferredProvider ? { preferredProvider } : {}),
      ...(headroomPairs.length > 0 ? { providerHeadroom: Object.fromEntries(headroomPairs) } : {}),
      ...(profile ? { profile } : {}),
      ...(inferredCapabilities.length > 0 ? { requiredCapabilities: inferredCapabilities } : {}),
      ...(effectivePreferredCapabilities.length > 0
        ? { preferredCapabilities: effectivePreferredCapabilities }
        : {}),
      capabilityMode: effectiveCapabilityMode,
      ...(dryRun ? { dryRun: true } : {}),
      ...(excludeGroups.length > 0 ? { excludeGroups } : {}),
      ...(excludeModels.length > 0 ? { excludeModels } : {}),
    });
    if (asJson) {
      console.log(
        JSON.stringify(
          redactDiagnosticUnknown({
            ok: true,
            ...(isAuto ? { mode: 'auto', classification, decomposition } : {}),
            ...decision,
            breakerPersistence,
          }),
          null,
          2,
        ),
      );
    } else {
      if (isAuto && classification) {
        console.log(
          `auto=true recommendedTier=${classification.recommendedTier} loadLevel=${classification.loadLevel} role=${classification.workloadRole} score=${classification.score} confidence=${classification.confidence}${classification.ambiguous ? ' ambiguous=true' : ''} taskKind=${classification.taskKind} category=${classification.category}${decomposition ? ` strategy=${decomposition.strategy}` : ''}`,
        );
      }
      const excludedSuffix =
        decision.excludedGroups.length > 0
          ? ` excluded=${decision.excludedGroups.join(',')}`
          : '';
      console.log(
        `tier=${decision.effectiveTier} group=${decision.groupId} model=${decision.modelId} provider=${decision.provider} configV=${decision.configVersion} breakerMode=${breakerPersistence.mode}${breakerPersistence.degraded ? ' degraded=true' : ''}${excludedSuffix}`,
      );
      console.log(`reason=${decision.reason}`);
    }
    return 0;
  } finally {
    breaker?.close();
    store.close();
  }
}

function cmdMemory(args: string[]): number {
  const sub = args[0];
  const rest = args.slice(1);
  const rootDir = getFlagValue(rest, '--root') ?? PROJECT_ROOT;
  const asJson = rest.includes('--json');

  const store = new MemoryStore({ rootDir });
  try {
    if (sub === 'add') {
      const title = getFlagValue(rest, '--title');
      const content = getFlagValue(rest, '--content');
      if (!title || !content) {
        throw new CliUsageError(
          'Usage: node bin/the-core.ts memory add --title <title> --content <text> [--tags a,b] [--verified] [--root <dir>] [--json]',
        );
      }
      const tagsRaw = getFlagValue(rest, '--tags');
      const tags = tagsRaw
        ? tagsRaw
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const verified = rest.includes('--verified');
      const scope = getFlagValue(rest, '--scope');
      const result = store.save({
        title,
        content,
        tags,
        verified,
        ...(scope ? { scope } : {}),
      });
      const safeResult = redactDiagnosticUnknown({
        ok: result.saved,
        ...result,
      }) as typeof result & { ok: boolean };
      if (asJson) {
        console.log(JSON.stringify(safeResult, null, 2));
      } else if (safeResult.saved) {
        console.log(`SAVED id=${safeResult.entry.id} importance=${safeResult.importance} file=${safeResult.filePath}`);
      } else {
        console.log(`SKIPPED importance=${safeResult.importance} reason=${safeResult.reason}`);
      }
      return safeResult.saved ? 0 : 1;
    }

    if (sub === 'search') {
      const queryParts: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === '--root' || arg === '--limit' || arg === '--max-chars' || arg === '--scope') {
          i++;
          continue;
        }
        if (
          arg.startsWith('--root=') ||
          arg.startsWith('--limit=') ||
          arg.startsWith('--max-chars=') ||
          arg.startsWith('--scope=') ||
          arg === '--json' ||
          arg === '--include-archived' ||
          arg === '--include-history' ||
          arg === '--exact-scope' ||
          arg === '--compact'
        ) {
          continue;
        }
        queryParts.push(arg);
      }
      const query = queryParts.join(' ');
      const limitRaw = getFlagValue(rest, '--limit');
      const limit = limitRaw ? Number(limitRaw) : 20;
      const scope = getFlagValue(rest, '--scope');
      const exactScope = rest.includes('--exact-scope');
      const includeArchived = rest.includes('--include-archived');
      const includeHistory = rest.includes('--include-history');
      const compactFlag = rest.includes('--compact');
      const maxCharsFlag = parsePositiveIntFlag(rest, '--max-chars');
      const wantsCompact = compactFlag || maxCharsFlag !== undefined;
      const maxChars = wantsCompact ? (maxCharsFlag ?? 1200) : undefined;

      const result = store.search(query, {
        limit: Number.isInteger(limit) && limit > 0 ? limit : 20,
        includeArchived,
        includeHistory,
        ...(scope ? { scope } : {}),
        ...(exactScope ? { exactScope: true } : {}),
      });

      if (asJson) {
        if (wantsCompact && maxChars !== undefined) {
          const safePayload = redactDiagnosticUnknown({
            ok: true,
            ...result,
            compact: true,
            maxChars,
            truncated: false,
            totalHits: result.hits.length,
            shownHits: result.hits.length,
            omittedHits: 0,
          }) as Record<string, unknown> & {
            hits: Array<{
              entry: { title: string; content: string; [k: string]: unknown };
              [k: string]: unknown;
            }>;
            truncated: boolean;
            totalHits: number;
            shownHits: number;
            omittedHits: number;
          };
          console.log(boundMemorySearchJson(safePayload, maxChars));
        } else {
          console.log(
            JSON.stringify(
              redactDiagnosticUnknown({
                ok: true,
                ...result,
              }),
              null,
              2,
            ),
          );
        }
      } else {
        const lines = [
          `strategy=${result.strategy} hits=${result.hits.length}`,
          ...result.hits.map(
            (hit) =>
              `- [${hit.entry.importance}] [${hit.entry.status ?? 'active'}]${hit.entry.locked ? ' [LOCKED]' : ''} ${hit.entry.id}: ${hit.entry.title} (${hit.filePath})`,
          ),
        ];
        const safeText = redactDiagnosticText(lines.join('\n'));
        console.log(
          wantsCompact && maxChars !== undefined ? truncateText(safeText, maxChars).text : safeText,
        );
      }
      return 0;
    }

    if (sub === 'rebuild') {
      const res = store.rebuildFromMarkdown();
      const safeRes = redactDiagnosticUnknown({
        ok: true,
        ...res,
      }) as typeof res & { ok: boolean };
      if (asJson) {
        console.log(JSON.stringify(safeRes, null, 2));
      } else {
        console.log(
          `REBUILT indexed=${safeRes.indexedCount} skipped=${safeRes.skippedFiles.length}`,
        );
      }
      return 0;
    }

    if (sub === 'maintain' && rest.includes('--undo')) {
      if (rest.includes('--apply')) throw new CliUsageError('Use either --apply or --undo.');
      const res = undoMaintenance(store);
      const safeRes = redactDiagnosticUnknown({ ok: true, ...res }) as typeof res & { ok: boolean };
      if (asJson) {
        console.log(JSON.stringify(safeRes, null, 2));
      } else if (!safeRes.undone) {
        console.log('NOTHING_TO_UNDO');
      } else {
        console.log(`UNDONE run=${safeRes.runId} restored=${safeRes.restored.length} skipped=${safeRes.skipped.length}`);
        for (const item of safeRes.restored) console.log(`- active ${item.id}: ${item.title}`);
        for (const item of safeRes.skipped) console.log(`- skipped (${item.reason}) ${item.id}: ${item.title}`);
      }
      return 0;
    }

    if (sub === 'maintain') {
      const daysRaw = getFlagValue(rest, '--stale-days');
      const staleDays = daysRaw ? Number(daysRaw) : DEFAULT_STALE_DAYS;
      if (!Number.isInteger(staleDays) || staleDays < 30) {
        throw new CliUsageError('--stale-days must be an integer >= 30.');
      }
      const res = maintainMemory(store, { apply: rest.includes('--apply'), staleDays });
      const safeRes = redactDiagnosticUnknown({ ok: true, ...res }) as typeof res & { ok: boolean };
      if (asJson) {
        console.log(JSON.stringify(safeRes, null, 2));
      } else {
        console.log(`${safeRes.applied ? 'APPLIED' : 'DRY_RUN'} scanned=${safeRes.scanned} actions=${safeRes.actions.length}`);
        for (const item of safeRes.actions) console.log(`- ${item.action} ${item.id}: ${item.title}`);
      }
      return 0;
    }

    throw new CliUsageError('Usage: node bin/the-core.ts memory <add|search|rebuild|maintain> [options]');
  } finally {
    store.close();
  }
}

function cmdSkills(args: string[]): number {
  const sub = args[0];
  const rest = args.slice(1);
  const asJson = rest.includes('--json');

  if (sub === 'propose') {
    const rootDir = getFlagValue(rest, '--root') ?? PROJECT_ROOT;
    const tag = getFlagValue(rest, '--tag');
    const scope = getFlagValue(rest, '--scope');
    const lessonRaw = getFlagValue(rest, '--lesson');
    const lessonIds = lessonRaw
      ? lessonRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    const slug = getFlagValue(rest, '--slug');
    const minLessons = parsePositiveIntFlag(rest, '--min-lessons');
    const langRaw = (getFlagValue(rest, '--lang') ?? 'vi').trim().toLowerCase();
    if (langRaw !== 'vi' && langRaw !== 'en') {
      throw new CliUsageError(
        `Invalid --lang "${langRaw}". Expected one of: vi, en.`,
      );
    }
    const lang = langRaw as SkillCandidateLang;
    const dryRun = rest.includes('--dry-run');
    const force = rest.includes('--force');
    const includeContent = rest.includes('--include-content');

    const result = redactDiagnosticUnknown(
      proposeSkillCandidates({
        rootDir,
        ...(tag ? { tag } : {}),
        ...(scope ? { scope } : {}),
        ...(lessonIds && lessonIds.length > 0 ? { lessonIds } : {}),
        ...(slug ? { slug } : {}),
        ...(minLessons !== undefined ? { minLessons } : {}),
        lang,
        dryRun,
        force,
        includeContent,
      }),
    ) as ReturnType<typeof proposeSkillCandidates>;

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `PROPOSE dryRun=${result.dryRun} evaluated=${result.evaluatedLessons} created=${result.created.length} updated=${result.updated.length} unchanged=${result.unchanged.length} skipped=${result.skipped.length}`,
      );
      for (const c of result.candidates) {
        console.log(
          `- [${c.status}] ${c.slug} (topic=${c.topicTag}, lessons=${c.lessonCount}, checklist=${c.checklist.passed ? 'PASS' : 'FAIL'})`,
        );
      }
    }
    return 0;
  }

  if (sub === 'candidates') {
    const rootDir = getFlagValue(rest, '--root') ?? PROJECT_ROOT;
    const statusRaw = (getFlagValue(rest, '--status') ?? 'all').trim().toLowerCase();
    if (
      statusRaw !== 'all' &&
      statusRaw !== 'pending' &&
      statusRaw !== 'approved' &&
      statusRaw !== 'rejected'
    ) {
      throw new CliUsageError(
        `Invalid --status "${statusRaw}". Expected one of: pending, approved, rejected, all.`,
      );
    }
    const slug = getFlagValue(rest, '--slug');
    const includeContent = rest.includes('--include-content');
    const candidates = redactDiagnosticUnknown(
      listSkillCandidates({
        rootDir,
        status: statusRaw as SkillCandidateStatus | 'all',
        ...(slug ? { slug } : {}),
        includeContent,
      }),
    ) as ReturnType<typeof listSkillCandidates>;

    if (asJson) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            count: candidates.length,
            candidates,
          },
          null,
          2,
        ),
      );
    } else {
      console.log(`candidates=${candidates.length}`);
      for (const c of candidates) {
        console.log(
          `- [${c.status}] ${c.slug} (topic=${c.topicTag}, lessons=${c.lessonCount}, checklist=${c.checklist.passed ? 'PASS' : 'FAIL'})`,
        );
      }
    }
    return 0;
  }

  if (sub === 'approve' || sub === 'reject') {
    const rootDir = getFlagValue(rest, '--root') ?? PROJECT_ROOT;
    const by = getFlagValue(rest, '--by');
    const note = getFlagValue(rest, '--note');
    const installedPath = sub === 'approve' ? getFlagValue(rest, '--installed-path') : undefined;
    const positionalArgs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (
        arg === '--root' ||
        arg === '--by' ||
        arg === '--note' ||
        arg === '--installed-path'
      ) {
        i++;
        continue;
      }
      if (
        arg.startsWith('--root=') ||
        arg.startsWith('--by=') ||
        arg.startsWith('--note=') ||
        arg.startsWith('--installed-path=') ||
        arg === '--json'
      ) {
        continue;
      }
      if (!arg.startsWith('--')) {
        positionalArgs.push(arg);
      }
    }
    const slug = positionalArgs[0];
    if (!slug) {
      throw new CliUsageError(
        sub === 'approve'
          ? 'Usage: node bin/the-core.ts skills approve <slug> [--by <actor>] [--installed-path <path>] [--note <text>] [--root <dir>] [--json]'
          : 'Usage: node bin/the-core.ts skills reject <slug> [--by <actor>] [--note <text>] [--root <dir>] [--json]',
      );
    }

    const res = redactDiagnosticUnknown(
      decideSkillCandidate({
        rootDir,
        slug,
        decision: sub === 'approve' ? 'approved' : 'rejected',
        ...(by ? { by } : {}),
        ...(note ? { note } : {}),
        ...(installedPath ? { installedPath } : {}),
      }),
    ) as ReturnType<typeof decideSkillCandidate>;

    if (asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `${res.status.toUpperCase()} slug=${res.slug} promoted=${res.promotedLessonIds.length} alreadyPromoted=${res.alreadyPromotedLessonIds.length}`,
      );
    }
    return 0;
  }

  if (sub !== 'debug-info' && sub !== 'debug_info' && sub !== 'list') {
    throw new CliUsageError(
      'Usage: node bin/the-core.ts skills <list|debug-info|propose|candidates|approve|reject> [options]',
    );
  }

  const customRoot = getFlagValue(rest, '--root');
  const configFlag = getFlagValue(rest, '--config');
  const { roots, allowedBaseDirs } = getDefaultSkillRoots(customRoot);
  const configAllowedDirs = loadOptionalConfigSkillAllowedDirs(configFlag);
  const allowedSymlinkDirs = resolveSkillAllowedDirs({
    configAllowedDirs,
    envValue: process.env.THE_CORE_SKILL_ALLOWED_DIRS,
  });

  const loader = new SkillLoader({
    roots,
    ...(allowedBaseDirs ? { allowedBaseDirs } : {}),
    allowedSymlinkDirs,
  });

  if (sub === 'debug-info' || sub === 'debug_info') {
    const info = redactDiagnosticUnknown(loader.getDebugInfo()) as ReturnType<
      SkillLoader['getDebugInfo']
    >;
    if (asJson) {
      console.log(JSON.stringify({ ok: true, ...info }, null, 2));
    } else {
      console.log(
        `platform=${info.platform} loaded=${info.loadedCount} blocked=${info.blockedCount}`,
      );
      for (const r of info.roots) {
        console.log(
          `root=${r.rootDir} exists=${r.exists} allowed=${r.allowed} readable=${r.readable}${r.reason ? ` reason="${r.reason}"` : ''}`,
        );
      }
      for (const s of info.skills) {
        console.log(
          `skill=${s.slug} kind=${s.kind ?? 'skill'} status=${s.status}${s.reason ? ` reason="${s.reason}"` : ''}`,
        );
      }
      for (const w of info.configWarnings) {
        console.log(`warning="${w}"`);
      }
    }
    return 0;
  }

  const skills = redactDiagnosticUnknown(loader.loadSkills()) as ReturnType<
    SkillLoader['loadSkills']
  >;
  if (asJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          count: skills.length,
          skills,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`skills=${skills.length}`);
    for (const s of skills) {
      console.log(`- [${s.kind}] ${s.slug}: ${s.description || s.name} (${s.filePath})`);
    }
  }
  return 0;
}

function cmdHandoff(args: string[]): number {
  const asJson = args.includes('--json');
  const rootDir = getFlagValue(args, '--root') ?? PROJECT_ROOT;
  const configPath = getFlagValue(args, '--config');
  const skillsRoot = getFlagValue(args, '--skills-root');
  const tierRaw = getFlagValue(args, '--tier') ?? 'medium';
  if (!(TIER_NAMES as readonly string[]).includes(tierRaw)) {
    throw new CliUsageError(
      `Invalid --tier "${tierRaw}". Expected one of: ${TIER_NAMES.join(', ')}.`,
    );
  }
  const query = getFlagValue(args, '--query') ?? '';
  const scope = getFlagValue(args, '--scope');
  const limitRaw = getFlagValue(args, '--limit');
  let limit = 5;
  if (limitRaw !== undefined) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new CliUsageError('Flag --limit must be a positive integer.');
    }
    limit = parsed;
  }
  const compactFlag = args.includes('--compact');
  const maxCharsFlag = parsePositiveIntFlag(args, '--max-chars');
  const wantsCompact = compactFlag || maxCharsFlag !== undefined;
  const maxChars = wantsCompact ? (maxCharsFlag ?? 1200) : undefined;

  const payload = redactDiagnosticUnknown(
    buildHandoff({
      rootDir,
      ...(configPath ? { configPath } : {}),
      ...(skillsRoot ? { skillRoots: [skillsRoot] } : {}),
      tier: tierRaw as TierName,
      query,
      ...(scope ? { scope } : {}),
      limit,
      ...(wantsCompact ? { compact: true, maxChars } : {}),
    }),
  ) as ReturnType<typeof buildHandoff>;

  if (asJson) {
    if (wantsCompact && maxChars !== undefined) {
      console.log(boundHandoffJson(payload, maxChars));
    } else {
      console.log(JSON.stringify(payload, null, 2));
    }
  } else {
    console.log(payload.compactText);
  }
  return 0;
}

function cmdLearning(args: string[]): number {
  const sub = args[0];
  const rest = args.slice(1);
  const rootDir = getFlagValue(rest, '--root') ?? PROJECT_ROOT;
  const asJson = rest.includes('--json');

  if (sub === 'record') {
    const title = getFlagValue(rest, '--title');
    const content = getFlagValue(rest, '--content');
    if (!title || !content) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts learning record --title <title> --content <text> [--tags a,b] [--verified] [--id <id>] [--source <src>] [--root <dir>] [--json]',
      );
    }
    const tagsRaw = getFlagValue(rest, '--tags');
    const tags = tagsRaw
      ? tagsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    const verified = rest.includes('--verified');
    const reinforceOnDuplicate = rest.includes('--reinforce-on-duplicate');
    const id = getFlagValue(rest, '--id');
    const source = getFlagValue(rest, '--source');
    const scope = getFlagValue(rest, '--scope');

    const store = new MemoryStore({ rootDir });
    try {
      const result = store.save({
        ...(id ? { id } : {}),
        ...(source ? { source } : {}),
        ...(scope ? { scope } : {}),
        ...(reinforceOnDuplicate ? { reinforceOnDuplicate: true } : {}),
        title,
        content,
        tags,
        verified,
      });
      const safeResult = redactDiagnosticUnknown({
        ok: result.status !== 'skipped',
        ...result,
      }) as typeof result & { ok: boolean };
      if (asJson) {
        console.log(JSON.stringify(safeResult, null, 2));
      } else if (safeResult.saved) {
        console.log(
          `${safeResult.status.toUpperCase()} id=${safeResult.entry.id} importance=${safeResult.importance} hash=${safeResult.contentHash.slice(0, 12)} file=${safeResult.filePath}`,
        );
      } else if (safeResult.status === 'duplicate') {
        console.log(
          `DUPLICATE of=${safeResult.duplicateOf.id} hash=${safeResult.contentHash.slice(0, 12)} reason=${safeResult.reason}`,
        );
      } else {
        console.log(`SKIPPED importance=${safeResult.importance} reason=${safeResult.reason}`);
      }
      return safeResult.status === 'skipped' ? 1 : 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'reinforce') {
    const flagId = getFlagValue(rest, '--id');
    const positionalArgs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--id' || arg === '--root') {
        i++;
        continue;
      }
      if (arg.startsWith('--id=') || arg.startsWith('--root=') || arg === '--json') {
        continue;
      }
      if (!arg.startsWith('--')) {
        positionalArgs.push(arg);
      }
    }
    const id = flagId ?? positionalArgs[0];
    if (!id) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts learning reinforce <id> [--id <id>] [--root <dir>] [--json]',
      );
    }
    const store = new MemoryStore({ rootDir });
    try {
      const res = store.reinforce(id);
      const safeRes = redactDiagnosticUnknown(res) as typeof res;
      if (asJson) {
        console.log(JSON.stringify(safeRes, null, 2));
      } else {
        console.log(`REINFORCED id=${safeRes.id} count=${safeRes.reinforceCount}`);
      }
      return 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'lock') {
    const flagId = getFlagValue(rest, '--id');
    const positionalArgs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--id' || arg === '--root') {
        i++;
        continue;
      }
      if (arg.startsWith('--id=') || arg.startsWith('--root=') || arg === '--json') {
        continue;
      }
      if (!arg.startsWith('--')) {
        positionalArgs.push(arg);
      }
    }
    const id = flagId ?? positionalArgs[0];
    if (!id) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts learning lock <id> [--id <id>] [--root <dir>] [--json]',
      );
    }
    const store = new MemoryStore({ rootDir });
    try {
      const res = redactDiagnosticUnknown(store.lock(id)) as ReturnType<MemoryStore['lock']>;
      console.log(asJson ? JSON.stringify(res, null, 2) : `LOCKED id=${res.id} file=${res.filePath}`);
      return 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'locked') {
    const limit = parsePositiveIntFlag(rest, '--limit') ?? 200;
    const store = new MemoryStore({ rootDir });
    try {
      const entries = redactDiagnosticUnknown(store.listLocked(limit)) as ReturnType<
        MemoryStore['listLocked']
      >;
      if (asJson) {
        console.log(
          JSON.stringify(
            {
              ok: true,
              count: entries.length,
              entries,
            },
            null,
            2,
          ),
        );
      } else {
        console.log(`locked=${entries.length}`);
        for (const e of entries) {
          console.log(`- [${e.importance}] ${e.id}: ${e.title}`);
        }
      }
      return 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'unlock') {
    const allowUnlock = process.env.THE_CORE_ALLOW_UNLOCK === '1';
    if (!allowUnlock) {
      throw new SafetyError(
        'Unlocking locked lessons is disabled by default. Set THE_CORE_ALLOW_UNLOCK=1 and pass --confirm-unlock <id> --reason "<why>" to unlock.',
      );
    }
    const flagId = getFlagValue(rest, '--id');
    const confirmId = getFlagValue(rest, '--confirm-unlock');
    const reason = getFlagValue(rest, '--reason');
    const positionalArgs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (
        arg === '--id' ||
        arg === '--root' ||
        arg === '--confirm-unlock' ||
        arg === '--reason'
      ) {
        i++;
        continue;
      }
      if (
        arg.startsWith('--id=') ||
        arg.startsWith('--root=') ||
        arg.startsWith('--confirm-unlock=') ||
        arg.startsWith('--reason=') ||
        arg === '--json'
      ) {
        continue;
      }
      if (!arg.startsWith('--')) {
        positionalArgs.push(arg);
      }
    }
    const id = flagId ?? positionalArgs[0];
    if (!id || !confirmId || !reason) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> [--id <id>] [--root <dir>] [--json]',
      );
    }
    const store = new MemoryStore({ rootDir });
    try {
      const res = redactDiagnosticUnknown(
        store.unlock(id, { confirmId, reason, allowUnlock: true }),
      ) as ReturnType<MemoryStore['unlock']>;
      console.log(
        asJson
          ? JSON.stringify(res, null, 2)
          : `UNLOCKED id=${res.id} reason="${res.reason}" file=${res.filePath}`,
      );
      return 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'archive' || sub === 'supersede' || sub === 'promote') {
    const flagId = getFlagValue(rest, '--id');
    const positionalArgs: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (
        arg === '--id' ||
        arg === '--root' ||
        arg === '--by' ||
        arg === '--superseded-by' ||
        arg === '--skill'
      ) {
        i++;
        continue;
      }
      if (
        arg.startsWith('--id=') ||
        arg.startsWith('--root=') ||
        arg.startsWith('--by=') ||
        arg.startsWith('--superseded-by=') ||
        arg.startsWith('--skill=') ||
        arg === '--json'
      ) {
        continue;
      }
      if (!arg.startsWith('--')) {
        positionalArgs.push(arg);
      }
    }
    const id = flagId ?? positionalArgs[0];
    if (!id) {
      throw new CliUsageError(
        sub === 'archive'
          ? 'Usage: node bin/the-core.ts learning archive <id> [--id <id>] [--root <dir>] [--json]'
          : sub === 'supersede'
            ? 'Usage: node bin/the-core.ts learning supersede <id> [--id <id>] [--by <replacement-id>|--superseded-by <replacement-id>] [--root <dir>] [--json]'
            : 'Usage: node bin/the-core.ts learning promote <id> --skill <slug> [--id <id>] [--root <dir>] [--json]',
      );
    }
    const supersededBy =
      sub === 'supersede'
        ? (getFlagValue(rest, '--by') ?? getFlagValue(rest, '--superseded-by'))
        : undefined;
    const skillSlug = sub === 'promote' ? getFlagValue(rest, '--skill') : undefined;
    if (sub === 'promote' && !skillSlug) {
      throw new CliUsageError(
        'Usage: node bin/the-core.ts learning promote <id> --skill <slug> [--id <id>] [--root <dir>] [--json]',
      );
    }

    const store = new MemoryStore({ rootDir });
    try {
      const res =
        sub === 'archive'
          ? store.archive(id)
          : sub === 'supersede'
            ? store.supersede(id, supersededBy)
            : store.promoteToSkill(id, skillSlug!);
      const safeRes = redactDiagnosticUnknown(res) as typeof res;
      if (asJson) {
        console.log(JSON.stringify(safeRes, null, 2));
      } else {
        const refPart = safeRes.supersededBy
          ? ` supersededBy=${safeRes.supersededBy}`
          : safeRes.promotedSkill
            ? ` promotedSkill=${safeRes.promotedSkill}`
            : '';
        console.log(
          `${safeRes.status.toUpperCase()} id=${safeRes.id} previousStatus=${safeRes.previousStatus}${refPart} file=${safeRes.filePath}`,
        );
      }
      return 0;
    } finally {
      store.close();
    }
  }

  if (sub === 'sync') {
    const checkOnly = rest.includes('--check') || rest.includes('--dry-run');
    const drift = inspectMemoryDriftReadOnly({ rootDir });

    if (checkOnly) {
      const payload = redactDiagnosticUnknown({
        ok: drift.inSync,
        mode: 'check',
        rebuilt: false,
        inSync: drift.inSync,
        ...drift,
      }) as Record<string, unknown>;
      if (asJson) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(
          `SYNC_CHECK inSync=${drift.inSync} markdown=${drift.markdownCount} index=${drift.indexCount} fts=${drift.ftsCount} missing=${drift.missingInIndex.length} orphaned=${drift.orphanedInIndex.length} stale=${drift.staleInIndex.length}`,
        );
      }
      return drift.inSync ? 0 : 1;
    }

    if (drift.inSync && (drift.indexExists || drift.markdownCount === 0)) {
      const payload = redactDiagnosticUnknown({
        ok: true,
        mode: 'sync',
        alreadyInSync: true,
        rebuilt: false,
        indexedCount: drift.indexCount,
        skippedFiles: [],
        drift,
      });
      if (asJson) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(`SYNC already_in_sync indexed=${drift.indexCount} skipped=0`);
      }
      return 0;
    }

    const store = new MemoryStore({ rootDir });
    try {
      const res = store.rebuildFromMarkdown();
      const postDrift = inspectMemoryDriftReadOnly({ rootDir });
      const ok = res.skippedFiles.length === 0 && !postDrift.indexError;
      const payload = redactDiagnosticUnknown({
        ok,
        mode: 'sync',
        alreadyInSync: false,
        rebuilt: true,
        indexedCount: res.indexedCount,
        skippedFiles: res.skippedFiles,
        drift: postDrift,
      });
      if (asJson) {
        console.log(JSON.stringify(payload, null, 2));
      } else {
        console.log(
          `SYNC rebuilt=${res.indexedCount} skipped=${res.skippedFiles.length} inSync=${postDrift.inSync}`,
        );
      }
      return ok ? 0 : 1;
    } finally {
      store.close();
    }
  }

  throw new CliUsageError(
    'Usage: node bin/the-core.ts learning <record|lock|locked|unlock|reinforce|archive|supersede|promote|sync> [options]',
  );
}

function cmdSelfcheck(args: string[]): number {
  const asJson = args.includes('--json');
  const strict = args.includes('--strict');
  const rootDir = getFlagValue(args, '--root') ?? PROJECT_ROOT;
  const configPath = getFlagValue(args, '--config');
  const skillsRoot = getFlagValue(args, '--skills-root');
  const breakerDbPath = getFlagValue(args, '--breaker-db');

  const report = runSelfcheck({
    rootDir,
    ...(configPath ? { configPath } : {}),
    ...(skillsRoot ? { skillRoots: [skillsRoot] } : {}),
    ...(breakerDbPath ? { breakerDbPath } : {}),
    strict,
  });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `SELFCHECK ok=${report.ok} strict=${report.strict} okCount=${report.summary.ok} info=${report.summary.info} warn=${report.summary.warn} error=${report.summary.error}`,
    );
    for (const item of report.checks) {
      console.log(`[${item.severity}] ${item.code} ${item.message}`);
    }
  }
  return report.ok ? 0 : 1;
}

function cmdInsight(args: string[]): number {
  const asJson = args.includes('--json');
  const rootDir = getFlagValue(args, '--root') ?? PROJECT_ROOT;
  const configPath = getFlagValue(args, '--config');
  const skillsRoot = getFlagValue(args, '--skills-root');
  const breakerDbPath = getFlagValue(args, '--breaker-db');
  const eventsPath = getFlagValue(args, '--events');

  const report = buildInsight({
    rootDir,
    ...(configPath ? { configPath } : {}),
    ...(skillsRoot ? { skillRoots: [skillsRoot] } : {}),
    ...(breakerDbPath ? { breakerDbPath } : {}),
    ...(eventsPath ? { eventsPath } : {}),
  });

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `INSIGHT telemetryAvailable=${report.dataSources.telemetryAvailable} memory=${report.memory.markdownCount} skillsLoaded=${report.skills.loadedCount} symlinkBlocked=${report.skills.symlinkBlockedCount}`,
    );
    for (const item of report.insights) {
      console.log(`[${item.severity}] ${item.code} ${item.message}`);
    }
  }
  return 0;
}

async function cmdRadar(args: string[]): Promise<number> {
  const sub = args[0];
  const rest = args.slice(1);
  const asJson = rest.includes('--json');
  const rootDir = getFlagValue(rest, '--root') ?? PROJECT_ROOT;

  if (sub === 'config' && rest[0] === 'validate') {
    const configRest = rest.slice(1);
    const configPath = getFlagValue(configRest, '--config') ?? resolveDefaultRadarConfigPath(rootDir);
    const config = loadRadarConfigFile(configPath);
    const payload = redactDiagnosticUnknown({
      ok: true,
      readOnly: true,
      configPath,
      schemaVersion: config.schemaVersion,
      source: config.source,
      windowDays: config.windowDays,
      minStars: config.minStars,
      maxResults: config.maxResults,
      lang: config.lang,
      profileCount: config.profiles.length,
      profileIds: config.profiles.map((p) => p.id),
    });
    if (asJson) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(
        `RADAR_CONFIG_VALID path=${redactDiagnosticText(configPath)} profiles=${config.profiles.length} windowDays=${config.windowDays} maxResults=${config.maxResults}`,
      );
    }
    return 0;
  }

  if (sub === 'scan') {
    const configPath = getFlagValue(rest, '--config');
    const topicIds = getRepeatedCsvFlagValues(rest, '--topic');
    const windowDays = parsePositiveIntFlag(rest, '--days');
    const limit = parsePositiveIntFlag(rest, '--limit');
    const rawMinStars = getFlagValue(rest, '--min-stars');
    let minStars: number | undefined;
    if (rawMinStars !== undefined) {
      const parsed = Number(rawMinStars);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new CliUsageError('Flag --min-stars must be a non-negative integer.');
      }
      minStars = parsed;
    }
    const rawLang = getFlagValue(rest, '--lang');
    let lang: RadarLang | undefined;
    if (rawLang !== undefined) {
      if (rawLang !== 'vi' && rawLang !== 'en') {
        throw new CliUsageError('Flag --lang must be "vi" or "en".');
      }
      lang = rawLang;
    }
    if (windowDays !== undefined && windowDays > 90) {
      throw new CliUsageError('Flag --days must be between 1 and 90.');
    }
    if (limit !== undefined && limit > 20) {
      throw new CliUsageError('Flag --limit must be between 1 and 20.');
    }

    const fixturePath = getFlagValue(rest, '--fixture');
    const report = await scanHotRepos({
      rootDir,
      ...(configPath ? { configPath } : {}),
      ...(topicIds.length > 0 ? { topicIds } : {}),
      ...(windowDays !== undefined ? { windowDays } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(minStars !== undefined ? { minStars } : {}),
      ...(lang ? { lang } : {}),
      ...(rest.includes('--no-readme') ? { fetchReadme: false } : {}),
      ...(rest.includes('--include-seen') ? { includeSeen: true } : {}),
      ...(rest.includes('--dry-run') ? { dryRun: true } : {}),
      ...(rest.includes('--no-state') ? { noState: true } : {}),
      ...(fixturePath ? { fixturePath } : {}),
    });

    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `RADAR_SCAN source=${report.source} items=${report.items.length} evaluated=${report.candidatesEvaluated} skippedSeen=${report.skippedSeenCount} dryRun=${report.dryRun}`,
      );
      for (const item of report.items) {
        console.log(`- ${item.repoFullName} (${item.stars}★, ${item.matchedProfiles.join(',')}) safety=${item.safety.passed ? 'PASS' : 'WARN'}`);
      }
      for (const warn of report.warnings) {
        console.log(`[WARN] ${warn}`);
      }
    }
    return 0;
  }

  throw new CliUsageError(
    'Usage: node bin/the-core.ts radar <config validate|scan> [options]',
  );
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printHelp();
    return 0;
  }

  const asJson = args.includes('--json');
  const cmd = args[0];
  const rest = args.slice(1);
  try {
    if (cmd === 'config') return cmdConfig(rest);
    if (cmd === 'route') return cmdRoute(rest);
    if (cmd === 'memory') return cmdMemory(rest);
    if (cmd === 'learning') return cmdLearning(rest);
    if (cmd === 'skills') return cmdSkills(rest);
    if (cmd === 'handoff') return cmdHandoff(rest);
    if (cmd === 'selfcheck') return cmdSelfcheck(rest);
    if (cmd === 'insight') return cmdInsight(rest);
    if (cmd === 'radar') return await cmdRadar(rest);
    throw new CliUsageError(`Unknown command: ${cmd}`);
  } catch (err) {
    if (asJson) {
      return emitJsonError(err);
    }
    console.error(redactDiagnosticText(err instanceof Error ? err.message : String(err)));
    if (err instanceof SafetyError) return 21;
    if (err instanceof ConfigValidationError) return 2;
    return 1;
  }
}

void main().then((code) => {
  process.exitCode = code;
});
