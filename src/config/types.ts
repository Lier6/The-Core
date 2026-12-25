export const TIER_NAMES = ['fast', 'low', 'medium', 'high'] as const;
export type TierName = (typeof TIER_NAMES)[number];

export const LOAD_TIERS = ['fast', 'light', 'heavy'] as const;
export type LoadTier = (typeof LOAD_TIERS)[number];

export const REASONING_LEVELS = ['low', 'medium', 'high'] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

export interface ModelProfileConfig {
  model?: string;
  loadTier?: LoadTier;
  reasoning?: ReasoningLevel;
  disabled?: boolean;
}

export interface ModelGroupConfig {
  id: string;
  provider: string;
  loadTier?: LoadTier;
  reasoning?: ReasoningLevel;
  models: readonly string[];
  disabledModels?: readonly string[];
  defaultModel: string;
  apiKeyEnvVar?: string;
  baseUrl?: string;
  allowEmptyApiKey?: boolean;
  priority?: number;
  capabilities?: readonly string[];
  profiles?: Record<string, ModelProfileConfig>;
  disabled?: boolean;
  enabled: boolean;
}

export interface TierRouteConfig {
  groups: readonly string[];
  fallbackTiers: readonly TierName[];
  description?: string;
}

export interface BreakerPolicyConfig {
  rateLimitThreshold: number;
  rateLimitCooldownMs: number;
  rateLimitMaxCooldownMs: number;
  quotaCooldownMs: number;
  halfOpenMaxProbes: number;
}

export interface SkillsPolicyConfig {
  allowedDirs?: readonly string[];
}

export const CAPABILITY_MODES = ['tier_first', 'capability_first'] as const;
export type CapabilityMode = (typeof CAPABILITY_MODES)[number];

export interface RoutingPolicyConfig {
  capabilityMode?: CapabilityMode;
}

export interface RoutingConfig {
  schemaVersion: number;
  groups: Record<string, ModelGroupConfig>;
  tiers: Record<TierName, TierRouteConfig>;
  breaker: BreakerPolicyConfig;
  routing?: RoutingPolicyConfig;
  skills?: SkillsPolicyConfig;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export interface ReloadResult {
  reloaded: boolean;
  version: number;
  error?: string;
}
