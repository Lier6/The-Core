import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { GroupCircuitBreaker } from '../src/circuit-breaker/index.ts';
import {
  getDefaultRoutingConfigPath,
  RoutingConfigStore,
} from '../src/config/index.ts';
import { DynamicRouter, RouterExhaustedError } from '../src/router/index.ts';

describe('Circuit Breaker (3-state: 429 vs quota) & Router Fallback', () => {
  const tempDirs: string[] = [];
  const breakers: GroupCircuitBreaker[] = [];
  const stores: RoutingConfigStore[] = [];

  function makeTempDir(prefix = 'agy-v3-cb-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (breakers.length > 0) {
      breakers.pop()!.close();
    }
    while (stores.length > 0) {
      stores.pop()!.close();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('transitions CLOSED -> OPEN (429 threshold) -> HALF_OPEN -> CLOSED and re-opens on probe fail', () => {
    let now = 1_000_000;
    const cb = new GroupCircuitBreaker({
      nowFn: () => now,
      policy: {
        rateLimitThreshold: 2,
        rateLimitCooldownMs: 30_000,
        rateLimitMaxCooldownMs: 120_000,
        quotaCooldownMs: 3_600_000,
        halfOpenMaxProbes: 1,
      },
    });
    breakers.push(cb);

    assert.equal(cb.canExecute('helium').state, 'CLOSED');

    // First 429 stays CLOSED (strike 1/2)
    cb.recordRateLimit429('helium', '429 temporary');
    assert.equal(cb.getState('helium').state, 'CLOSED');

    // Second 429 opens with short cooldown
    cb.recordRateLimit429('helium', '429 again Bearer sk-secret12345678901234');
    const opened = cb.getState('helium');
    assert.equal(opened.state, 'OPEN');
    assert.equal(opened.failureKind, 'rate_limit_429');
    assert.equal(opened.cooldownMs, 30_000);
    assert.equal(opened.lastError?.includes('sk-secret12345678901234'), false);
    assert.equal(cb.canExecute('helium').allowed, false);

    // Advance past 30s -> HALF_OPEN grants exactly 1 probe
    now += 30_000;
    const probe = cb.canExecute('helium');
    assert.equal(probe.allowed, true);
    assert.equal(probe.state, 'HALF_OPEN');
    assert.equal(probe.isProbe, true);
    // Second concurrent call while probe is in-flight is blocked
    assert.equal(cb.canExecute('helium').allowed, false);

    // Probe fails with 429 -> re-opens with doubled cooldown (60s)
    cb.recordRateLimit429('helium', 'probe 429');
    const reopened = cb.getState('helium');
    assert.equal(reopened.state, 'OPEN');
    assert.equal(reopened.cooldownMs, 60_000);

    // Advance 60s -> HALF_OPEN -> success resets to CLOSED
    now += 60_000;
    assert.equal(cb.canExecute('helium').state, 'HALF_OPEN');
    cb.recordSuccess('helium');
    const closed = cb.getState('helium');
    assert.equal(closed.state, 'CLOSED');
    assert.equal(closed.failureKind, null);
    assert.equal(closed.openStrikes, 0);
  });

  it('separates quota_exhausted (immediate OPEN, long cooldown) and falls back across groups & tiers', () => {
    let now = 2_000_000;
    const store = new RoutingConfigStore({ configPath: getDefaultRoutingConfigPath() });
    stores.push(store);
    const cb = new GroupCircuitBreaker({
      nowFn: () => now,
      policy: store.getConfig().breaker,
    });
    breakers.push(cb);
    const router = new DynamicRouter({ configStore: store, breaker: cb });

    // Single quota error immediately locks "heavy-high" for quotaCooldownMs (1h)
    router.reportQuotaExhausted('heavy-high', 'monthly quota exceeded');
    const qState = cb.getState('heavy-high');
    assert.equal(qState.state, 'OPEN');
    assert.equal(qState.failureKind, 'quota_exhausted');
    assert.equal(qState.cooldownMs, 3_600_000);

    // Still "high" tier, automatically falls back from heavy-high -> heavy-medium
    const fallbackGroup = router.route({ tier: 'high' });
    assert.equal(fallbackGroup.effectiveTier, 'high');
    assert.equal(fallbackGroup.groupId, 'heavy-medium');
    assert.equal(fallbackGroup.isFallback, true);
    assert.equal(fallbackGroup.isCrossTierFallback, false);

    // 429-open heavy-medium as well -> cross-tier fallback high -> medium -> light-low
    router.reportRateLimit429('heavy-medium', '429-1');
    router.reportRateLimit429('heavy-medium', '429-2');
    const crossTier = router.route({ tier: 'high' });
    assert.equal(crossTier.effectiveTier, 'medium');
    assert.equal(crossTier.groupId, 'light-low');
    assert.equal(crossTier.isCrossTierFallback, true);

    // Disabling cross-tier fallback throws RouterExhaustedError
    assert.throws(
      () => router.route({ tier: 'high', allowCrossTierFallback: false }),
      RouterExhaustedError,
    );

    // After 30s, heavy-medium transitions to HALF_OPEN (short cooldown) while heavy-high stays OPEN (long quota cooldown)
    now += 30_000;
    assert.equal(cb.getState('heavy-high').state, 'OPEN');
    const probeRoute = router.route({ tier: 'high' });
    assert.equal(probeRoute.groupId, 'heavy-medium');
    assert.equal(probeRoute.breakerState, 'HALF_OPEN');
    assert.equal(probeRoute.isProbe, true);
  });

  it('persists OPEN breaker state across simulated restart via SQLite', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'breaker.sqlite');
    const now = 5_000_000;

    const cb1 = new GroupCircuitBreaker({ dbPath, nowFn: () => now });
    cb1.recordQuotaExhausted('helium', 'quota depleted');
    assert.equal(cb1.getState('helium').state, 'OPEN');
    cb1.close();

    const cb2 = new GroupCircuitBreaker({ dbPath, nowFn: () => now + 10_000 });
    breakers.push(cb2);
    const restored = cb2.getState('helium');
    assert.equal(restored.state, 'OPEN');
    assert.equal(restored.failureKind, 'quota_exhausted');
    assert.equal(cb2.canExecute('helium').allowed, false);
  });
});
