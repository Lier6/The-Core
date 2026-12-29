import {
  GroupCircuitBreaker,
  type BreakerState,
  type GroupCircuitRecord,
} from '../circuit-breaker/index.ts';
import {
  DEFAULT_CAPABILITY_MODE,
  getActiveGroupModels,
  isGroupRoutable,
  TIER_NAMES,
  type CapabilityMode,
  type ModelGroupConfig,
  type RoutingConfig,
  type RoutingConfigStore,
  type TierName,
} from '../config/index.ts';

export interface RouteRequest {
  tier: TierName;
  preferredModel?: string;
  preferredProvider?: string;
  profile?: string;
  requiredCapabilities?: readonly string[];
  preferredCapabilities?: readonly string[];
  capabilityMode?: CapabilityMode;
  allowCrossTierFallback?: boolean;
  /** Quota left per provider, in percent. Work then moves toward the provider with more left. */
  providerHeadroom?: Readonly<Record<string, number>>;
  dryRun?: boolean;
  excludeGroups?: readonly string[];
  excludeModels?: readonly string[];
}

export interface RouteFallbackCandidate {
  tier: TierName;
  groupId: string;
  provider: string;
  modelId: string;
}

export interface RouteDecision {
  requestedTier: TierName;
  effectiveTier: TierName;
  groupId: string;
  provider: string;
  modelId: string;
  configVersion: number;
  breakerState: BreakerState;
  isProbe: boolean;
  isFallback: boolean;
  isCrossTierFallback: boolean;
  isModelFallback?: boolean;
  capabilityMatched?: boolean;
  matchedPreferredCapabilities?: string[];
  excludedGroups: string[];
  excludedModels?: string[];
  fallbackCandidates?: RouteFallbackCandidate[];
  reason: string;
}

export interface RouterStatusSnapshot {
  configVersion: number;
  lastReloadError?: string;
  tiers: Record<TierName, readonly string[]>;
  enabledGroups: string[];
  breakerStates: GroupCircuitRecord[];
}

export class RouterExhaustedError extends Error {
  readonly code = 'ROUTER_EXHAUSTED' as const;
  readonly tier: TierName;
  readonly retryAfterMs: number;
  readonly attemptedGroups: readonly string[];
  readonly excludedGroups: readonly string[];

  constructor(
    tier: TierName,
    retryAfterMs: number,
    attemptedGroups: readonly string[],
    excludedGroups: readonly string[] = [],
  ) {
    const excludedNote = excludedGroups.length > 0 ? `, excluded: ${excludedGroups.join(', ')}` : '';
    super(
      `No eligible model group available for tier "${tier}" (attempted: ${attemptedGroups.join(', ') || 'none'}${excludedNote}, retryAfterMs=${retryAfterMs}).`,
    );
    this.name = 'RouterExhaustedError';
    this.tier = tier;
    this.retryAfterMs = retryAfterMs;
    this.attemptedGroups = [...attemptedGroups];
    this.excludedGroups = [...excludedGroups];
  }
}

export interface DynamicRouterOptions {
  configStore: RoutingConfigStore;
  breaker?: GroupCircuitBreaker;
  autoReloadOnRoute?: boolean;
}

function normalizeStringList(items?: readonly string[]): { list: string[]; lowerSet: Set<string> } {
  const list: string[] = [];
  const lowerSet = new Set<string>();
  if (!items) return { list, lowerSet };
  for (const raw of items) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || lowerSet.has(key)) continue;
    lowerSet.add(key);
    list.push(trimmed);
  }
  return { list, lowerSet };
}

function groupSatisfiesCapabilities(
  group: ModelGroupConfig,
  requiredCapabilitiesLower: ReadonlySet<string>,
): boolean {
  if (requiredCapabilitiesLower.size === 0) return true;
  if (!group.capabilities || group.capabilities.length === 0) return false;
  const groupCaps = new Set(group.capabilities.map((c) => c.toLowerCase()));
  for (const reqCap of requiredCapabilitiesLower) {
    if (!groupCaps.has(reqCap)) {
      return false;
    }
  }
  return true;
}

function scorePreferredCapabilities(
  group: ModelGroupConfig,
  preferredCapabilitiesLower: readonly string[],
): { matches: string[]; score: number } {
  if (preferredCapabilitiesLower.length === 0 || !group.capabilities || group.capabilities.length === 0) {
    return { matches: [], score: 0 };
  }
  const groupCaps = new Set(group.capabilities.map((c) => c.toLowerCase()));
  const matches: string[] = [];
  let score = 0;
  const total = preferredCapabilitiesLower.length;
  for (let i = 0; i < total; i++) {
    const cap = preferredCapabilitiesLower[i]!;
    if (groupCaps.has(cap)) {
      matches.push(cap);
      score += total - i;
    }
  }
  return { matches, score };
}

/** Below this, a provider is only used when nothing else in the tier can take the task. */
export const LOW_HEADROOM_PERCENT = 20;

/**
 * Quota in coarse steps (0, 0.25, 0.5, 0.75), so small changes never flip a thread between CLIs.
 * An unknown provider counts as half full.
 */
function headroomLevel(percent: number | undefined): number {
  return percent === undefined ? 0.5 : Math.min(0.75, Math.floor(percent / 25) * 0.25);
}

function orderedEligibleModelsForGroup(
  group: ModelGroupConfig,
  opts: {
    preferredModel?: string;
    profile?: string;
    excludedModelsLower: ReadonlySet<string>;
  },
): {
  models: string[];
  primaryDefault: string | undefined;
  disabledByProfile: boolean;
  preferredModelMatched: boolean;
} {
  const activeModels = getActiveGroupModels(group);
  let profileModel: string | undefined;
  if (opts.profile && group.profiles?.[opts.profile]) {
    const profileCfg = group.profiles[opts.profile];
    if (profileCfg.disabled === true) {
      return { models: [], primaryDefault: undefined, disabledByProfile: true, preferredModelMatched: false };
    }
    if (profileCfg.model && activeModels.includes(profileCfg.model)) {
      profileModel = profileCfg.model;
    }
  }

  const ordered: string[] = [];
  const pushUnique = (candidate?: string): void => {
    if (!candidate) return;
    if (!activeModels.includes(candidate)) return;
    if (!ordered.includes(candidate)) {
      ordered.push(candidate);
    }
  };

  let matchedPref: string | undefined;
  if (opts.preferredModel) {
    matchedPref = activeModels.find(
      (m) => m.toLowerCase() === opts.preferredModel!.trim().toLowerCase(),
    );
    pushUnique(matchedPref);
  }
  pushUnique(profileModel);
  pushUnique(group.defaultModel);
  for (const m of activeModels) {
    pushUnique(m);
  }

  const primaryDefault = profileModel ?? (activeModels.includes(group.defaultModel) ? group.defaultModel : activeModels[0]);
  const filtered = ordered.filter((m) => !opts.excludedModelsLower.has(m.toLowerCase()));
  const preferredModelMatched = Boolean(
    matchedPref && filtered.some((m) => m.toLowerCase() === matchedPref!.toLowerCase()),
  );
  return { models: filtered, primaryDefault, disabledByProfile: false, preferredModelMatched };
}

/**
 * 2-tier dynamic portfolio router:
 * - Tier 1 (caller contract): callers request by TierName (fast | low | medium | high) plus optional capability/model filters.
 * - Tier 2 (config-driven): tiers map to model groups, intra-group backup models, and cross-tier fallback chains with circuit breaking.
 */
export class DynamicRouter {
  private readonly configStore: RoutingConfigStore;
  private readonly breaker: GroupCircuitBreaker;
  private readonly autoReloadOnRoute: boolean;

  constructor(opts: DynamicRouterOptions) {
    this.configStore = opts.configStore;
    this.autoReloadOnRoute = opts.autoReloadOnRoute ?? true;
    this.breaker =
      opts.breaker ??
      new GroupCircuitBreaker({
        policy: opts.configStore.getConfig().breaker,
      });
  }

  getBreaker(): GroupCircuitBreaker {
    return this.breaker;
  }

  getConfigStore(): RoutingConfigStore {
    return this.configStore;
  }

  private getLatestConfig(): RoutingConfig {
    if (this.autoReloadOnRoute) {
      const res = this.configStore.reloadIfChanged();
      if (res.reloaded) {
        this.breaker.updatePolicy(this.configStore.getConfig().breaker);
      }
    }
    return this.configStore.getConfig();
  }

  route(req: RouteRequest): RouteDecision {
    const config = this.getLatestConfig();
    const version = this.configStore.getVersion();
    const tierCfg = config.tiers[req.tier];
    if (!tierCfg) {
      throw new Error(`Unknown routing tier "${req.tier}".`);
    }

    const tierChain: TierName[] =
      req.allowCrossTierFallback === false
        ? [req.tier]
        : [req.tier, ...tierCfg.fallbackTiers];

    const normalizedExcluded: string[] = [];
    const excludedSet = new Set<string>();
    if (req.excludeGroups) {
      for (const raw of req.excludeGroups) {
        if (typeof raw !== 'string') continue;
        const trimmed = raw.trim();
        if (!trimmed || excludedSet.has(trimmed)) continue;
        excludedSet.add(trimmed);
        normalizedExcluded.push(trimmed);
      }
    }

    const { list: normalizedExcludedModels, lowerSet: excludedModelsLower } = normalizeStringList(
      req.excludeModels,
    );
    const { lowerSet: requiredCapsLower } = normalizeStringList(req.requiredCapabilities);
    const { list: normalizedPreferredCaps } = normalizeStringList(req.preferredCapabilities);
    const preferredCapsLower = normalizedPreferredCaps.map((c) => c.toLowerCase());
    const capabilityMode: CapabilityMode =
      req.capabilityMode ?? config.routing?.capabilityMode ?? DEFAULT_CAPABILITY_MODE;
    const preferredModelTrimmed = req.preferredModel?.trim() || undefined;
    const preferredProviderLower = req.preferredProvider?.trim().toLowerCase() || undefined;

    const headroom = req.providerHeadroom
      ? new Map(Object.entries(req.providerHeadroom).map(([k, v]) => [k.trim().toLowerCase(), v]))
      : undefined;
    const quotaOf = (slot: { group: ModelGroupConfig }): number | undefined =>
      headroom?.get(slot.group.provider.toLowerCase());
    const quotaIsLow = (slot: { group: ModelGroupConfig }): boolean =>
      (quotaOf(slot) ?? 100) < LOW_HEADROOM_PERCENT;
    const maxCapScore = (preferredCapsLower.length * (preferredCapsLower.length + 1)) / 2 || 1;

    const attemptedGroups: string[] = [];
    const retryWaits: number[] = [];
    const seenGroupIds = new Set<string>();

    interface EvaluatedSlot {
      tier: TierName;
      tIdx: number;
      gIdx: number;
      groupId: string;
      group: ModelGroupConfig;
      models: string[];
      primaryDefault: string | undefined;
      modelMatched: boolean;
      capMatched: boolean;
      preferredCapMatches: string[];
      preferredCapScore: number;
      providerMatched: boolean;
      state: BreakerState;
      isProbe: boolean;
    }

    const validSlots: EvaluatedSlot[] = [];

    for (let tIdx = 0; tIdx < tierChain.length; tIdx++) {
      const candidateTier = tierChain[tIdx];
      const routeSpec = config.tiers[candidateTier];
      if (!routeSpec) continue;

      for (let gIdx = 0; gIdx < routeSpec.groups.length; gIdx++) {
        const groupId = routeSpec.groups[gIdx];
        seenGroupIds.add(groupId);
        if (excludedSet.has(groupId)) {
          continue;
        }
        const group = config.groups[groupId];
        if (!group || !isGroupRoutable(group)) {
          continue;
        }

        const { models, primaryDefault, disabledByProfile, preferredModelMatched } =
          orderedEligibleModelsForGroup(group, {
            preferredModel: preferredModelTrimmed,
            profile: req.profile ?? (group.profiles?.[candidateTier] ? candidateTier : undefined),
            excludedModelsLower,
          });
        if (disabledByProfile || models.length === 0) {
          continue;
        }

        if (!attemptedGroups.includes(groupId)) {
          attemptedGroups.push(groupId);
        }

        const check = this.breaker.peekCanExecute(groupId);
        if (!check.allowed) {
          if (check.retryAfterMs > 0) {
            retryWaits.push(check.retryAfterMs);
          }
          continue;
        }

        const prefMatch = scorePreferredCapabilities(group, preferredCapsLower);
        validSlots.push({
          tier: candidateTier,
          tIdx,
          gIdx,
          groupId,
          group,
          models,
          primaryDefault,
          modelMatched: preferredModelMatched,
          capMatched: groupSatisfiesCapabilities(group, requiredCapsLower),
          preferredCapMatches: prefMatch.matches,
          preferredCapScore: prefMatch.score,
          providerMatched: preferredProviderLower
            ? group.provider.toLowerCase() === preferredProviderLower
            : true,
          state: check.state,
          isProbe: check.isProbe,
        });
      }
    }

    if ((preferredProviderLower || preferredModelTrimmed) && req.allowCrossTierFallback !== false) {
      const extraGroups = Object.values(config.groups).sort(
        (a, b) => (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) || a.id.localeCompare(b.id),
      );
      let extraIdx = 0;
      for (const group of extraGroups) {
        if (seenGroupIds.has(group.id) || excludedSet.has(group.id) || !isGroupRoutable(group)) {
          continue;
        }
        const providerMatched = preferredProviderLower
          ? group.provider.toLowerCase() === preferredProviderLower
          : false;
        const homeTier = TIER_NAMES.find((t) => config.tiers[t]?.groups.includes(group.id)) ?? req.tier;
        const profileKey =
          req.profile ?? (group.profiles?.[req.tier] ? req.tier : group.profiles?.[homeTier] ? homeTier : undefined);
        const { models, primaryDefault, disabledByProfile, preferredModelMatched } =
          orderedEligibleModelsForGroup(group, {
            preferredModel: preferredModelTrimmed,
            profile: profileKey,
            excludedModelsLower,
          });
        if (disabledByProfile || models.length === 0) {
          continue;
        }
        if (!preferredModelMatched && !providerMatched) {
          continue;
        }

        if (!attemptedGroups.includes(group.id)) {
          attemptedGroups.push(group.id);
        }

        const check = this.breaker.peekCanExecute(group.id);
        if (!check.allowed) {
          if (check.retryAfterMs > 0) {
            retryWaits.push(check.retryAfterMs);
          }
          continue;
        }

        const prefMatch = scorePreferredCapabilities(group, preferredCapsLower);
        validSlots.push({
          tier: homeTier,
          tIdx: tierChain.length,
          gIdx: extraIdx++,
          groupId: group.id,
          group,
          models,
          primaryDefault,
          modelMatched: preferredModelMatched,
          capMatched: groupSatisfiesCapabilities(group, requiredCapsLower),
          preferredCapMatches: prefMatch.matches,
          preferredCapScore: prefMatch.score,
          providerMatched: preferredProviderLower ? providerMatched : true,
          state: check.state,
          isProbe: check.isProbe,
        });
      }
    }

    if (validSlots.length === 0) {
      const minRetryAfterMs = retryWaits.length > 0 ? Math.min(...retryWaits) : 0;
      throw new RouterExhaustedError(req.tier, minRetryAfterMs, attemptedGroups, normalizedExcluded);
    }

    // Prefer explicit preferredModel/preferredProvider matches first, then order by capabilityMode.
    const rankedSlots = [...validSlots].sort((a, b) => {
      if (preferredModelTrimmed && a.modelMatched !== b.modelMatched) {
        return a.modelMatched ? -1 : 1;
      }
      if (preferredProviderLower && a.providerMatched !== b.providerMatched) {
        return a.providerMatched ? -1 : 1;
      }
      if (capabilityMode === 'capability_first') {
        if (a.capMatched !== b.capMatched) return a.capMatched ? -1 : 1;
        if (a.tIdx !== b.tIdx) return a.tIdx - b.tIdx;
      } else {
        if (a.tIdx !== b.tIdx) return a.tIdx - b.tIdx;
        if (a.capMatched !== b.capMatched) return a.capMatched ? -1 : 1;
      }
      if (headroom) {
        if (quotaIsLow(a) !== quotaIsLow(b)) return quotaIsLow(a) ? 1 : -1;
        // Capability fit (0-1) and quota left (0-0.75) weigh in together.
        const rank = (slot: EvaluatedSlot): number =>
          slot.preferredCapScore / maxCapScore + headroomLevel(quotaOf(slot));
        const diff = rank(b) - rank(a);
        if (Math.abs(diff) > 1e-9) return diff;
        // Even score: spend the fuller quota before falling back to the configured order.
        return headroomLevel(quotaOf(b)) - headroomLevel(quotaOf(a)) || a.gIdx - b.gIdx;
      }
      if (a.preferredCapScore !== b.preferredCapScore) {
        return b.preferredCapScore - a.preferredCapScore;
      }
      return a.gIdx - b.gIdx;
    });

    let winner: EvaluatedSlot | undefined;
    if (req.dryRun === true) {
      winner = rankedSlots[0]!;
    } else {
      for (const slot of rankedSlots) {
        const commit = this.breaker.canExecute(slot.groupId);
        if (commit.allowed) {
          winner = {
            ...slot,
            state: commit.state,
            isProbe: commit.isProbe,
          };
          break;
        }
        if (commit.retryAfterMs > 0) {
          retryWaits.push(commit.retryAfterMs);
        }
      }
      if (!winner) {
        const minRetryAfterMs = retryWaits.length > 0 ? Math.min(...retryWaits) : 0;
        throw new RouterExhaustedError(req.tier, minRetryAfterMs, attemptedGroups, normalizedExcluded);
      }
    }

    const modelId = winner.models[0]!;
    const isCrossTier = winner.tier !== req.tier;
    const isGroupFallback = winner.gIdx > 0 || winner.tIdx >= tierChain.length;
    const isModelFallback =
      !preferredModelTrimmed &&
      winner.primaryDefault !== undefined &&
      modelId !== winner.primaryDefault;
    const isFallback = isCrossTier || isGroupFallback || isModelFallback;

    const fallbackCandidates: RouteFallbackCandidate[] = [];
    const seenCandidateKeys = new Set<string>([`${winner.group.provider.toLowerCase()}::${modelId.toLowerCase()}`]);

    for (const slot of rankedSlots) {
      for (const candidateModel of slot.models) {
        const key = `${slot.group.provider.toLowerCase()}::${candidateModel.toLowerCase()}`;
        if (seenCandidateKeys.has(key)) continue;
        seenCandidateKeys.add(key);
        fallbackCandidates.push({
          tier: slot.tier,
          groupId: slot.groupId,
          provider: slot.group.provider,
          modelId: candidateModel,
        });
        if (fallbackCandidates.length >= 4) break;
      }
      if (fallbackCandidates.length >= 4) break;
    }

    const reasons: string[] = [];
    if (isCrossTier) {
      reasons.push(`cross-tier fallback ${req.tier}->${winner.tier}`);
    }
    if (isGroupFallback) {
      reasons.push(`group fallback to "${winner.groupId}"`);
    }
    if (isModelFallback) {
      reasons.push(`intra-group model fallback to "${modelId}"`);
    }
    if (requiredCapsLower.size > 0 && !winner.capMatched) {
      reasons.push('capability degraded fallback');
    }
    if (headroom && headroom.size > 0) {
      reasons.push(`quota left ${[...headroom].map(([p, v]) => `${p}=${Math.round(v)}%`).join(', ')}`);
    }
    if (winner.isProbe) {
      reasons.push('HALF_OPEN probe');
    }
    if (reasons.length === 0) {
      reasons.push(`primary group "${winner.groupId}" for tier "${req.tier}"`);
    }

    return {
      requestedTier: req.tier,
      effectiveTier: winner.tier,
      groupId: winner.groupId,
      provider: winner.group.provider,
      modelId,
      configVersion: version,
      breakerState: winner.state,
      isProbe: winner.isProbe,
      isFallback,
      isCrossTierFallback: isCrossTier,
      ...(isModelFallback ? { isModelFallback: true } : {}),
      ...(requiredCapsLower.size > 0 ? { capabilityMatched: winner.capMatched } : {}),
      ...(winner.preferredCapMatches.length > 0
        ? { matchedPreferredCapabilities: winner.preferredCapMatches }
        : {}),
      excludedGroups: normalizedExcluded,
      ...(normalizedExcludedModels.length > 0 ? { excludedModels: normalizedExcludedModels } : {}),
      ...(fallbackCandidates.length > 0 ? { fallbackCandidates } : {}),
      reason: reasons.join('; '),
    };
  }

  reportSuccess(groupId: string): GroupCircuitRecord {
    return this.breaker.recordSuccess(groupId);
  }

  reportRateLimit429(groupId: string, errorMessage?: string): GroupCircuitRecord {
    return this.breaker.recordRateLimit429(groupId, errorMessage);
  }

  reportQuotaExhausted(
    groupId: string,
    errorMessage?: string,
    customCooldownMs?: number,
  ): GroupCircuitRecord {
    return this.breaker.recordQuotaExhausted(groupId, errorMessage, customCooldownMs);
  }

  getStatus(): RouterStatusSnapshot {
    const config = this.getLatestConfig();
    const lastReloadError = this.configStore.getLastReloadError();
    const tiers = {
      fast: [...config.tiers.fast.groups],
      low: [...config.tiers.low.groups],
      medium: [...config.tiers.medium.groups],
      high: [...config.tiers.high.groups],
    };
    const enabledGroups = Object.values(config.groups)
      .filter((g) => isGroupRoutable(g))
      .map((g) => g.id);

    return {
      configVersion: this.configStore.getVersion(),
      ...(lastReloadError ? { lastReloadError } : {}),
      tiers,
      enabledGroups,
      breakerStates: this.breaker.getAllStates(),
    };
  }
}
