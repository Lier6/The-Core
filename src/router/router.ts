import {
  GroupCircuitBreaker,
  type BreakerState,
  type GroupCircuitRecord,
} from '../circuit-breaker/index.ts';
import {
  getActiveGroupModels,
  isGroupRoutable,
  type RoutingConfig,
  type RoutingConfigStore,
  type TierName,
} from '../config/index.ts';

export interface RouteRequest {
  tier: TierName;
  preferredModel?: string;
  profile?: string;
  allowCrossTierFallback?: boolean;
  excludeGroups?: readonly string[];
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
  excludedGroups: string[];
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

/**
 * 2-tier dynamic router:
 * - Tier 1 (caller contract): callers request strictly by TierName (fast | low | medium | high).
 * - Tier 2 (config-driven): tiers map to model groups & fallback chains defined strictly in JSON config.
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

    const attemptedGroups: string[] = [];
    const retryWaits: number[] = [];

    for (let tIdx = 0; tIdx < tierChain.length; tIdx++) {
      const candidateTier = tierChain[tIdx];
      const routeSpec = config.tiers[candidateTier];
      if (!routeSpec) continue;
      const isCrossTier = tIdx > 0;

      for (let gIdx = 0; gIdx < routeSpec.groups.length; gIdx++) {
        const groupId = routeSpec.groups[gIdx];
        if (excludedSet.has(groupId)) {
          continue;
        }
        const group = config.groups[groupId];
        if (!group || !isGroupRoutable(group)) {
          continue;
        }

        const activeModels = getActiveGroupModels(group);
        let profileModel: string | undefined;
        if (req.profile && group.profiles?.[req.profile]) {
          const profileCfg = group.profiles[req.profile];
          if (profileCfg.disabled === true) {
            continue;
          }
          if (profileCfg.model && activeModels.includes(profileCfg.model)) {
            profileModel = profileCfg.model;
          }
        }

        if (!attemptedGroups.includes(groupId)) {
          attemptedGroups.push(groupId);
        }

        const check = this.breaker.canExecute(groupId);
        if (!check.allowed) {
          if (check.retryAfterMs > 0) {
            retryWaits.push(check.retryAfterMs);
          }
          continue;
        }

        const isGroupFallback = gIdx > 0;
        const isFallback = isCrossTier || isGroupFallback;
        const modelId =
          req.preferredModel && activeModels.includes(req.preferredModel)
            ? req.preferredModel
            : profileModel
              ? profileModel
              : activeModels.includes(group.defaultModel)
                ? group.defaultModel
                : activeModels[0];

        const reasons: string[] = [];
        if (isCrossTier) {
          reasons.push(`cross-tier fallback ${req.tier}->${candidateTier}`);
        }
        if (isGroupFallback) {
          reasons.push(`group fallback to "${groupId}"`);
        }
        if (check.isProbe) {
          reasons.push('HALF_OPEN probe');
        }
        if (reasons.length === 0) {
          reasons.push(`primary group "${groupId}" for tier "${req.tier}"`);
        }

        return {
          requestedTier: req.tier,
          effectiveTier: candidateTier,
          groupId,
          provider: group.provider,
          modelId,
          configVersion: version,
          breakerState: check.state,
          isProbe: check.isProbe,
          isFallback,
          isCrossTierFallback: isCrossTier,
          excludedGroups: normalizedExcluded,
          reason: reasons.join('; '),
        };
      }
    }

    const minRetryAfterMs = retryWaits.length > 0 ? Math.min(...retryWaits) : 0;
    throw new RouterExhaustedError(req.tier, minRetryAfterMs, attemptedGroups, normalizedExcluded);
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
