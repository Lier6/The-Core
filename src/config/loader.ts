import fs from 'node:fs';
import path from 'node:path';
import {
  assertNoSecretLeak,
  isSensitivePath,
  redactDiagnosticText,
  SafetyError,
} from '../safety/guard.ts';
import {
  CAPABILITY_MODES,
  LOAD_TIERS,
  REASONING_LEVELS,
  TIER_NAMES,
  type BreakerPolicyConfig,
  type CapabilityMode,
  type LoadTier,
  type ModelGroupConfig,
  type ModelProfileConfig,
  type ReasoningLevel,
  type ReloadResult,
  type RoutingConfig,
  type RoutingPolicyConfig,
  type SkillsPolicyConfig,
  type TierName,
  type TierRouteConfig,
  type ValidationResult,
} from './types.ts';

export const ROUTING_SCHEMA_VERSION = 3;

export const DEFAULT_CAPABILITY_MODE: CapabilityMode = 'tier_first';

export const DEFAULT_BREAKER_POLICY: BreakerPolicyConfig = {
  rateLimitThreshold: 2,
  rateLimitCooldownMs: 30_000,
  rateLimitMaxCooldownMs: 180_000,
  quotaCooldownMs: 3_600_000,
  halfOpenMaxProbes: 1,
};

const TIER_NAME_SET = new Set<string>(TIER_NAMES);
const CAPABILITY_MODE_SET = new Set<string>(CAPABILITY_MODES);
const LOAD_TIER_SET = new Set<string>(LOAD_TIERS);
const REASONING_LEVEL_SET = new Set<string>(REASONING_LEVELS);
const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const GROUP_ID_RE = /^[a-z0-9][a-z0-9-_]*$/i;
const FORBIDDEN_SECRET_KEYS = new Set([
  'apikey',
  'api_key',
  'secret',
  'token',
  'password',
  'privatekey',
  'private_key',
]);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export class ConfigValidationError extends Error {
  readonly errors: readonly string[];

  constructor(errors: readonly string[]) {
    const sanitized = errors.map((e) => redactDiagnosticText(e));
    super(`Invalid routing configuration:\n- ${sanitized.join('\n- ')}`);
    this.name = 'ConfigValidationError';
    this.errors = sanitized;
  }
}

export function getActiveGroupModels(group: ModelGroupConfig): string[] {
  const disabledSet = new Set(group.disabledModels ?? []);
  return group.models.filter((m) => !disabledSet.has(m));
}

export function isGroupRoutable(group: ModelGroupConfig): boolean {
  return group.enabled && group.disabled !== true && getActiveGroupModels(group).length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isLoopbackBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed || /[\s\\]/.test(trimmed)) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

function validateNonNegativeInt(
  raw: unknown,
  fallback: number,
  min: number,
  label: string,
  errors: string[],
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min) {
    errors.push(`${label} must be an integer >= ${min}.`);
    return fallback;
  }
  return raw;
}

function validateGroup(
  groupId: string,
  raw: unknown,
  errors: string[],
): ModelGroupConfig | undefined {
  const label = `groups.${groupId}`;
  if (!GROUP_ID_RE.test(groupId)) {
    errors.push(`${label}: invalid group ID (allowed: letters, digits, -, _).`);
  }
  if (!isPlainObject(raw)) {
    errors.push(`${label} must be an object.`);
    return undefined;
  }

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
      errors.push(`${label}.${key} is forbidden in config; use apiKeyEnvVar instead.`);
    }
  }

  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  if (!provider) {
    errors.push(`${label}.provider must be a non-empty string.`);
  }

  let loadTier: LoadTier | undefined;
  if (raw.loadTier !== undefined) {
    if (typeof raw.loadTier !== 'string' || !LOAD_TIER_SET.has(raw.loadTier.trim())) {
      errors.push(`${label}.loadTier must be one of ${LOAD_TIERS.join(', ')}.`);
    } else {
      loadTier = raw.loadTier.trim() as LoadTier;
    }
  }

  let reasoning: ReasoningLevel | undefined;
  if (raw.reasoning !== undefined) {
    if (typeof raw.reasoning !== 'string' || !REASONING_LEVEL_SET.has(raw.reasoning.trim())) {
      errors.push(`${label}.reasoning must be one of ${REASONING_LEVELS.join(', ')}.`);
    } else {
      reasoning = raw.reasoning.trim() as ReasoningLevel;
    }
  }

  const models: string[] = [];
  const disabledModelSet = new Set<string>();
  if (!Array.isArray(raw.models) || raw.models.length === 0) {
    errors.push(`${label}.models must be a non-empty array of model IDs.`);
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.models.length; i++) {
      const m = raw.models[i];
      if (typeof m === 'string') {
        const trimmed = m.trim();
        if (!trimmed) {
          errors.push(`${label}.models[${i}] must be a non-empty string.`);
          continue;
        }
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          models.push(trimmed);
        }
        continue;
      }
      if (isPlainObject(m)) {
        const id = typeof m.id === 'string' ? m.id.trim() : '';
        if (!id) {
          errors.push(`${label}.models[${i}].id must be a non-empty string.`);
          continue;
        }
        if (m.disabled !== undefined && typeof m.disabled !== 'boolean') {
          errors.push(`${label}.models[${i}].disabled must be a boolean.`);
        }
        if (
          m.loadTier !== undefined &&
          (typeof m.loadTier !== 'string' || !LOAD_TIER_SET.has(m.loadTier.trim()))
        ) {
          errors.push(`${label}.models[${i}].loadTier must be one of ${LOAD_TIERS.join(', ')}.`);
        }
        if (
          m.reasoning !== undefined &&
          (typeof m.reasoning !== 'string' || !REASONING_LEVEL_SET.has(m.reasoning.trim()))
        ) {
          errors.push(
            `${label}.models[${i}].reasoning must be one of ${REASONING_LEVELS.join(', ')}.`,
          );
        }
        if (!seen.has(id)) {
          seen.add(id);
          models.push(id);
        }
        if (m.disabled === true) {
          disabledModelSet.add(id);
        }
        continue;
      }
      errors.push(`${label}.models[${i}] must be a non-empty string or model entry object.`);
    }
    if (models.length === 0) {
      errors.push(`${label}.models must contain at least one valid model ID.`);
    }
  }

  if (raw.disabledModels !== undefined) {
    if (!Array.isArray(raw.disabledModels)) {
      errors.push(`${label}.disabledModels must be an array of model IDs.`);
    } else {
      for (let i = 0; i < raw.disabledModels.length; i++) {
        const dm = raw.disabledModels[i];
        if (typeof dm !== 'string' || !dm.trim()) {
          errors.push(`${label}.disabledModels[${i}] must be a non-empty string.`);
          continue;
        }
        const trimmed = dm.trim();
        if (models.length > 0 && !models.includes(trimmed)) {
          errors.push(`${label}.disabledModels[${i}] "${trimmed}" must be listed in models[].`);
          continue;
        }
        disabledModelSet.add(trimmed);
      }
    }
  }
  const disabledModels = disabledModelSet.size > 0 ? [...disabledModelSet] : undefined;

  let defaultModel = models[0] ?? '';
  if (raw.defaultModel !== undefined) {
    if (typeof raw.defaultModel !== 'string' || !raw.defaultModel.trim()) {
      errors.push(`${label}.defaultModel must be a non-empty string.`);
    } else {
      defaultModel = raw.defaultModel.trim();
      if (models.length > 0 && !models.includes(defaultModel)) {
        errors.push(`${label}.defaultModel "${defaultModel}" must be listed in models[].`);
      }
    }
  }

  let apiKeyEnvVar: string | undefined;
  if (raw.apiKeyEnvVar !== undefined) {
    if (typeof raw.apiKeyEnvVar !== 'string' || !ENV_VAR_NAME_RE.test(raw.apiKeyEnvVar.trim())) {
      errors.push(`${label}.apiKeyEnvVar must be an uppercase env var name.`);
    } else {
      apiKeyEnvVar = raw.apiKeyEnvVar.trim();
    }
  }

  let baseUrl: string | undefined;
  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== 'string' || !raw.baseUrl.trim()) {
      errors.push(`${label}.baseUrl must be a non-empty URL string.`);
    } else {
      try {
        const parsed = new URL(raw.baseUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          errors.push(`${label}.baseUrl must use http: or https: protocol.`);
        } else if (parsed.username || parsed.password) {
          errors.push(`${label}.baseUrl must not contain embedded credentials.`);
        } else {
          baseUrl = raw.baseUrl.trim();
        }
      } catch {
        errors.push(`${label}.baseUrl is not a valid URL.`);
      }
    }
  }

  let allowEmptyApiKey: boolean | undefined;
  if (raw.allowEmptyApiKey !== undefined) {
    if (typeof raw.allowEmptyApiKey !== 'boolean') {
      errors.push(`${label}.allowEmptyApiKey must be a boolean.`);
    } else {
      allowEmptyApiKey = raw.allowEmptyApiKey;
      if (allowEmptyApiKey && (!baseUrl || !isLoopbackBaseUrl(baseUrl))) {
        errors.push(
          `${label}.allowEmptyApiKey is only allowed when baseUrl targets loopback (127.0.0.1, localhost, or [::1]).`,
        );
      }
    }
  }

  let priority: number | undefined;
  if (raw.priority !== undefined) {
    if (typeof raw.priority !== 'number' || !Number.isFinite(raw.priority)) {
      errors.push(`${label}.priority must be a finite number.`);
    } else {
      priority = raw.priority;
    }
  }

  let capabilities: string[] | undefined;
  if (raw.capabilities !== undefined) {
    if (
      !Array.isArray(raw.capabilities) ||
      !raw.capabilities.every((c) => typeof c === 'string' && c.trim().length > 0)
    ) {
      errors.push(`${label}.capabilities must be an array of non-empty strings.`);
    } else {
      capabilities = raw.capabilities.map((c) => c.trim());
    }
  }

  let profiles: Record<string, ModelProfileConfig> | undefined;
  if (raw.profiles !== undefined) {
    if (!isPlainObject(raw.profiles)) {
      errors.push(`${label}.profiles must be an object mapping profile IDs to profile configs.`);
    } else {
      const parsedProfiles: Record<string, ModelProfileConfig> = {};
      for (const [profileId, rawProfile] of Object.entries(raw.profiles)) {
        const pLabel = `${label}.profiles.${profileId}`;
        if (!GROUP_ID_RE.test(profileId)) {
          errors.push(`${pLabel}: invalid profile ID (allowed: letters, digits, -, _).`);
        }
        if (!isPlainObject(rawProfile)) {
          errors.push(`${pLabel} must be an object.`);
          continue;
        }
        const profile: ModelProfileConfig = {};
        if (rawProfile.model !== undefined) {
          if (typeof rawProfile.model !== 'string' || !rawProfile.model.trim()) {
            errors.push(`${pLabel}.model must be a non-empty string.`);
          } else {
            const trimmedModel = rawProfile.model.trim();
            if (models.length > 0 && !models.includes(trimmedModel)) {
              errors.push(`${pLabel}.model "${trimmedModel}" must be listed in models[].`);
            } else {
              profile.model = trimmedModel;
            }
          }
        }
        if (rawProfile.loadTier !== undefined) {
          if (
            typeof rawProfile.loadTier !== 'string' ||
            !LOAD_TIER_SET.has(rawProfile.loadTier.trim())
          ) {
            errors.push(`${pLabel}.loadTier must be one of ${LOAD_TIERS.join(', ')}.`);
          } else {
            profile.loadTier = rawProfile.loadTier.trim() as LoadTier;
          }
        }
        if (rawProfile.reasoning !== undefined) {
          if (
            typeof rawProfile.reasoning !== 'string' ||
            !REASONING_LEVEL_SET.has(rawProfile.reasoning.trim())
          ) {
            errors.push(`${pLabel}.reasoning must be one of ${REASONING_LEVELS.join(', ')}.`);
          } else {
            profile.reasoning = rawProfile.reasoning.trim() as ReasoningLevel;
          }
        }
        if (rawProfile.disabled !== undefined) {
          if (typeof rawProfile.disabled !== 'boolean') {
            errors.push(`${pLabel}.disabled must be a boolean.`);
          } else if (rawProfile.disabled) {
            profile.disabled = true;
          }
        }
        parsedProfiles[profileId] = profile;
      }
      if (Object.keys(parsedProfiles).length > 0) {
        profiles = parsedProfiles;
      }
    }
  }

  let rawEnabled: boolean | undefined;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') {
      errors.push(`${label}.enabled must be a boolean.`);
    } else {
      rawEnabled = raw.enabled;
    }
  }

  let rawDisabled: boolean | undefined;
  if (raw.disabled !== undefined) {
    if (typeof raw.disabled !== 'boolean') {
      errors.push(`${label}.disabled must be a boolean.`);
    } else {
      rawDisabled = raw.disabled;
    }
  }

  const isDisabled = rawDisabled === true || rawEnabled === false;
  const enabled = !isDisabled;

  return {
    id: groupId,
    provider,
    ...(loadTier ? { loadTier } : {}),
    ...(reasoning ? { reasoning } : {}),
    models,
    ...(disabledModels ? { disabledModels } : {}),
    defaultModel,
    ...(apiKeyEnvVar ? { apiKeyEnvVar } : {}),
    ...(baseUrl ? { baseUrl } : {}),
    ...(allowEmptyApiKey !== undefined ? { allowEmptyApiKey } : {}),
    ...(priority !== undefined ? { priority } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(profiles ? { profiles } : {}),
    ...(rawDisabled === true ? { disabled: true } : {}),
    enabled,
  };
}

function validateTierRoute(
  tierName: TierName,
  raw: unknown,
  definedGroupIds: Set<string>,
  errors: string[],
): TierRouteConfig | undefined {
  const label = `tiers.${tierName}`;
  if (!isPlainObject(raw)) {
    errors.push(`${label} must be an object.`);
    return undefined;
  }

  const groups: string[] = [];
  if (!Array.isArray(raw.groups) || raw.groups.length === 0) {
    errors.push(`${label}.groups must be a non-empty array of group IDs.`);
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < raw.groups.length; i++) {
      const g = raw.groups[i];
      if (typeof g !== 'string' || !g.trim()) {
        errors.push(`${label}.groups[${i}] must be a non-empty string.`);
        continue;
      }
      const id = g.trim();
      if (!definedGroupIds.has(id)) {
        errors.push(`${label}.groups[${i}] references undefined group "${id}".`);
        continue;
      }
      if (!seen.has(id)) {
        seen.add(id);
        groups.push(id);
      }
    }
  }

  const fallbackTiers: TierName[] = [];
  if (raw.fallbackTiers !== undefined) {
    if (!Array.isArray(raw.fallbackTiers)) {
      errors.push(`${label}.fallbackTiers must be an array of tier names.`);
    } else {
      const seen = new Set<string>();
      for (let i = 0; i < raw.fallbackTiers.length; i++) {
        const fb = raw.fallbackTiers[i];
        if (typeof fb !== 'string' || !TIER_NAME_SET.has(fb)) {
          errors.push(`${label}.fallbackTiers[${i}] must be one of ${TIER_NAMES.join(', ')}.`);
          continue;
        }
        if (fb === tierName) {
          errors.push(`${label}.fallbackTiers[${i}] cannot reference itself ("${tierName}").`);
          continue;
        }
        if (!seen.has(fb)) {
          seen.add(fb);
          fallbackTiers.push(fb as TierName);
        }
      }
    }
  }

  let description: string | undefined;
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string') {
      errors.push(`${label}.description must be a string.`);
    } else {
      description = raw.description.trim();
    }
  }

  return {
    groups,
    fallbackTiers,
    ...(description ? { description } : {}),
  };
}

export function validateRoutingConfig(raw: unknown): ValidationResult<RoutingConfig> {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Routing config root must be a JSON object.'] };
  }

  if (raw.schemaVersion !== ROUTING_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal ${ROUTING_SCHEMA_VERSION}.`);
  }

  const groups: Record<string, ModelGroupConfig> = {};
  const definedGroupIds = new Set<string>();
  if (!isPlainObject(raw.groups) || Object.keys(raw.groups).length === 0) {
    errors.push('groups must be a non-empty object mapping group IDs to group configs.');
  } else {
    for (const [groupId, rawGroup] of Object.entries(raw.groups)) {
      const parsed = validateGroup(groupId, rawGroup, errors);
      if (parsed) {
        groups[groupId] = parsed;
        definedGroupIds.add(groupId);
      }
    }
  }

  const tiers = {} as Record<TierName, TierRouteConfig>;
  if (!isPlainObject(raw.tiers)) {
    errors.push(`tiers must be an object containing ${TIER_NAMES.join(', ')}.`);
  } else {
    for (const key of Object.keys(raw.tiers)) {
      if (!TIER_NAME_SET.has(key)) {
        errors.push(`tiers.${key} is not a valid tier name (${TIER_NAMES.join(', ')}).`);
      }
    }
    for (const tierName of TIER_NAMES) {
      if (raw.tiers[tierName] === undefined) {
        errors.push(`tiers.${tierName} is required.`);
        continue;
      }
      const parsed = validateTierRoute(tierName, raw.tiers[tierName], definedGroupIds, errors);
      if (parsed) {
        tiers[tierName] = parsed;
      }
    }
  }

  const rawBreaker = isPlainObject(raw.breaker) ? raw.breaker : undefined;
  if (raw.breaker !== undefined && !rawBreaker) {
    errors.push('breaker must be an object when provided.');
  }
  const breaker: BreakerPolicyConfig = {
    rateLimitThreshold: validateNonNegativeInt(
      rawBreaker?.rateLimitThreshold,
      DEFAULT_BREAKER_POLICY.rateLimitThreshold,
      1,
      'breaker.rateLimitThreshold',
      errors,
    ),
    rateLimitCooldownMs: validateNonNegativeInt(
      rawBreaker?.rateLimitCooldownMs,
      DEFAULT_BREAKER_POLICY.rateLimitCooldownMs,
      1,
      'breaker.rateLimitCooldownMs',
      errors,
    ),
    rateLimitMaxCooldownMs: validateNonNegativeInt(
      rawBreaker?.rateLimitMaxCooldownMs,
      DEFAULT_BREAKER_POLICY.rateLimitMaxCooldownMs,
      1,
      'breaker.rateLimitMaxCooldownMs',
      errors,
    ),
    quotaCooldownMs: validateNonNegativeInt(
      rawBreaker?.quotaCooldownMs,
      DEFAULT_BREAKER_POLICY.quotaCooldownMs,
      1,
      'breaker.quotaCooldownMs',
      errors,
    ),
    halfOpenMaxProbes: validateNonNegativeInt(
      rawBreaker?.halfOpenMaxProbes,
      DEFAULT_BREAKER_POLICY.halfOpenMaxProbes,
      1,
      'breaker.halfOpenMaxProbes',
      errors,
    ),
  };

  if (breaker.rateLimitMaxCooldownMs < breaker.rateLimitCooldownMs) {
    errors.push('breaker.rateLimitMaxCooldownMs must be >= breaker.rateLimitCooldownMs.');
  }

  let routing: RoutingPolicyConfig | undefined;
  if (raw.routing !== undefined) {
    if (!isPlainObject(raw.routing)) {
      errors.push('routing must be an object when provided.');
    } else {
      const parsedRouting: RoutingPolicyConfig = {};
      if (raw.routing.capabilityMode !== undefined) {
        if (
          typeof raw.routing.capabilityMode !== 'string' ||
          !CAPABILITY_MODE_SET.has(raw.routing.capabilityMode.trim())
        ) {
          errors.push(`routing.capabilityMode must be one of ${CAPABILITY_MODES.join(', ')}.`);
        } else {
          parsedRouting.capabilityMode = raw.routing.capabilityMode.trim() as CapabilityMode;
        }
      }
      routing = parsedRouting;
    }
  }

  let skills: SkillsPolicyConfig | undefined;
  if (raw.skills !== undefined) {
    if (!isPlainObject(raw.skills)) {
      errors.push('skills must be an object when provided.');
    } else {
      const parsedSkills: SkillsPolicyConfig = {};
      if (raw.skills.allowedDirs !== undefined) {
        if (!Array.isArray(raw.skills.allowedDirs)) {
          errors.push('skills.allowedDirs must be an array of non-empty directory strings.');
        } else {
          const seenDirs = new Set<string>();
          const allowedDirs: string[] = [];
          for (let i = 0; i < raw.skills.allowedDirs.length; i++) {
            const entry = raw.skills.allowedDirs[i];
            if (typeof entry !== 'string' || !entry.trim()) {
              errors.push(`skills.allowedDirs[${i}] must be a non-empty string.`);
              continue;
            }
            const trimmed = entry.trim();
            if (isSensitivePath(trimmed)) {
              errors.push(`skills.allowedDirs[${i}] points to a sensitive path.`);
              continue;
            }
            const resolved = path.resolve(trimmed);
            if (path.dirname(resolved) === resolved) {
              errors.push(`skills.allowedDirs[${i}] cannot be a filesystem root.`);
              continue;
            }
            if (!seenDirs.has(trimmed)) {
              seenDirs.add(trimmed);
              allowedDirs.push(trimmed);
            }
          }
          parsedSkills.allowedDirs = allowedDirs;
        }
      }
      skills = parsedSkills;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors: errors.map((e) => redactDiagnosticText(e)) };
  }

  return {
    ok: true,
    value: {
      schemaVersion: ROUTING_SCHEMA_VERSION,
      groups,
      tiers,
      breaker,
      ...(routing ? { routing } : {}),
      ...(skills ? { skills } : {}),
    },
  };
}

export function getDefaultRoutingConfigPath(): string {
  return path.resolve(import.meta.dirname, '..', '..', 'config', 'routing.example.json');
}

export function getDefaultLocalRoutingConfigPath(): string {
  return path.resolve(import.meta.dirname, '..', '..', 'config', 'routing.local.json');
}

export function resolveDefaultConfigPath(baseDir?: string): string {
  if (baseDir) {
    const localPath = path.resolve(baseDir, 'config', 'routing.local.json');
    if (fs.existsSync(localPath)) {
      return localPath;
    }
    const examplePath = path.resolve(baseDir, 'config', 'routing.example.json');
    if (fs.existsSync(examplePath)) {
      return examplePath;
    }
  }
  const defaultLocal = getDefaultLocalRoutingConfigPath();
  if (fs.existsSync(defaultLocal)) {
    return defaultLocal;
  }
  return getDefaultRoutingConfigPath();
}

function readAndValidateFile(filePath: string): { rawText: string; config: RoutingConfig } {
  const resolved = path.resolve(filePath);
  if (isSensitivePath(resolved)) {
    throw new SafetyError(`Refusing to load routing config from sensitive path: ${resolved}`);
  }
  const rawText = fs.readFileSync(resolved, 'utf8');
  assertNoSecretLeak(rawText, path.basename(resolved));
  const parsedJson = JSON.parse(rawText) as unknown;
  const validation = validateRoutingConfig(parsedJson);
  if (!validation.ok) {
    throw new ConfigValidationError(validation.errors);
  }
  return { rawText, config: validation.value };
}

export function loadRoutingConfigFile(filePath = getDefaultRoutingConfigPath()): RoutingConfig {
  return readAndValidateFile(filePath).config;
}

export interface RoutingConfigStoreOptions {
  configPath: string;
  autoWatch?: boolean;
  debounceMs?: number;
  onReload?: (config: RoutingConfig, version: number) => void;
  onReloadError?: (error: Error) => void;
}

/**
 * Holds a validated RoutingConfig snapshot and performs atomic, fail-safe hot-reloads
 * when the JSON file changes on disk. Invalid edits never clobber the active snapshot.
 */
export class RoutingConfigStore {
  readonly configPath: string;
  private readonly debounceMs: number;
  private readonly onReload?: (config: RoutingConfig, version: number) => void;
  private readonly onReloadError?: (error: Error) => void;
  private current: RoutingConfig;
  private version = 1;
  private lastMtimeMs: number;
  private lastSize: number;
  private lastRawText: string;
  private lastReloadError?: string;
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(opts: RoutingConfigStoreOptions) {
    this.configPath = path.resolve(opts.configPath);
    this.debounceMs = opts.debounceMs ?? 50;
    this.onReload = opts.onReload;
    this.onReloadError = opts.onReloadError;

    const initial = readAndValidateFile(this.configPath);
    const stat = fs.statSync(this.configPath);
    this.current = initial.config;
    this.lastRawText = initial.rawText;
    this.lastMtimeMs = stat.mtimeMs;
    this.lastSize = stat.size;

    if (opts.autoWatch) {
      this.startWatching();
    }
  }

  getConfig(): RoutingConfig {
    return this.current;
  }

  getVersion(): number {
    return this.version;
  }

  getLastReloadError(): string | undefined {
    return this.lastReloadError;
  }

  reloadIfChanged(forceRead = false): ReloadResult {
    if (this.closed) {
      return { reloaded: false, version: this.version };
    }

    try {
      const stat = fs.statSync(this.configPath);
      if (!forceRead && stat.mtimeMs === this.lastMtimeMs && stat.size === this.lastSize) {
        return { reloaded: false, version: this.version };
      }

      const rawText = fs.readFileSync(this.configPath, 'utf8');
      if (rawText === this.lastRawText) {
        this.lastMtimeMs = stat.mtimeMs;
        this.lastSize = stat.size;
        return { reloaded: false, version: this.version };
      }

      const next = readAndValidateFile(this.configPath);
      this.current = next.config;
      this.lastRawText = next.rawText;
      this.lastMtimeMs = stat.mtimeMs;
      this.lastSize = stat.size;
      this.lastReloadError = undefined;
      this.version += 1;

      this.onReload?.(this.current, this.version);
      return { reloaded: true, version: this.version };
    } catch (err) {
      const message = redactDiagnosticText(err instanceof Error ? err.message : String(err));
      this.lastReloadError = message;
      const safeErr = err instanceof Error ? new Error(message) : new Error(message);
      this.onReloadError?.(safeErr);
      return { reloaded: false, version: this.version, error: message };
    }
  }

  startWatching(): void {
    if (this.watcher || this.closed) {
      return;
    }

    const dir = path.dirname(this.configPath);
    const targetBase = path.basename(this.configPath);
    const watcher = fs.watch(dir, (_eventType, filename) => {
      if (this.closed) return;
      if (filename && filename.toString() !== targetBase) {
        return;
      }
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
      }
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.reloadIfChanged(true);
      }, this.debounceMs);
      this.debounceTimer.unref?.();
    });

    watcher.unref?.();
    this.watcher = watcher;
  }

  stopWatching(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
  }

  close(): void {
    this.closed = true;
    this.stopWatching();
  }
}
