import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_BREAKER_POLICY, type BreakerPolicyConfig } from '../config/index.ts';
import { redactSensitiveText } from '../safety/guard.ts';

export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';
export type FailureKind = 'rate_limit_429' | 'quota_exhausted';

export interface GroupCircuitRecord {
  groupId: string;
  state: BreakerState;
  failureKind: FailureKind | null;
  failureCount: number;
  openStrikes: number;
  openedAtMs: number | null;
  cooldownMs: number;
  probeInFlight: boolean;
  lastError: string | null;
}

export interface CanExecuteResult {
  allowed: boolean;
  state: BreakerState;
  isProbe: boolean;
  retryAfterMs: number;
  failureKind: FailureKind | null;
}

export interface GroupCircuitBreakerOptions {
  policy?: Partial<BreakerPolicyConfig>;
  nowFn?: () => number;
  db?: DatabaseSync;
  dbPath?: string;
}

interface BreakerRow {
  group_id: string;
  state: BreakerState;
  failure_kind: FailureKind | null;
  failure_count: number;
  open_strikes: number;
  opened_at_ms: number | null;
  cooldown_ms: number;
  last_error: string | null;
}

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS group_circuit_breaker (
  group_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  failure_kind TEXT,
  failure_count INTEGER NOT NULL DEFAULT 0,
  open_strikes INTEGER NOT NULL DEFAULT 0,
  opened_at_ms INTEGER,
  cooldown_ms INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
`;

function createEmptyRecord(groupId: string): GroupCircuitRecord {
  return {
    groupId,
    state: 'CLOSED',
    failureKind: null,
    failureCount: 0,
    openStrikes: 0,
    openedAtMs: null,
    cooldownMs: 0,
    probeInFlight: false,
    lastError: null,
  };
}

function cloneRecord(rec: GroupCircuitRecord): GroupCircuitRecord {
  return { ...rec };
}

/**
 * 3-state circuit breaker (CLOSED -> OPEN -> HALF_OPEN) keyed by model group ID.
 * Separates transient 429 rate-limits (threshold + short exponential cooldown)
 * from quota exhaustion (immediate OPEN + long cooldown).
 */
export class GroupCircuitBreaker {
  private policy: BreakerPolicyConfig;
  private readonly nowFn: () => number;
  private readonly states: Map<string, GroupCircuitRecord>;
  private readonly activeProbes: Map<string, number>;
  private readonly db?: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly stmtUpsert?: ReturnType<DatabaseSync['prepare']>;
  private readonly stmtDelete?: ReturnType<DatabaseSync['prepare']>;
  private closed = false;

  constructor(opts?: GroupCircuitBreakerOptions) {
    this.policy = {
      ...DEFAULT_BREAKER_POLICY,
      ...(opts?.policy ?? {}),
    };
    this.nowFn = opts?.nowFn ?? (() => Date.now());
    this.states = new Map<string, GroupCircuitRecord>();
    this.activeProbes = new Map<string, number>();

    if (opts?.db) {
      this.db = opts.db;
      this.ownsDb = false;
      try {
        this.db.exec('PRAGMA busy_timeout = 5000;');
      } catch {
        // Ignore if shared DB rejects pragma.
      }
    } else if (opts?.dbPath) {
      if (opts.dbPath !== ':memory:') {
        fs.mkdirSync(path.dirname(path.resolve(opts.dbPath)), { recursive: true });
      }
      this.db = new DatabaseSync(opts.dbPath);
      this.ownsDb = true;
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    } else {
      this.ownsDb = false;
    }

    if (this.db) {
      this.db.exec(CREATE_TABLE_SQL);
      this.stmtUpsert = this.db.prepare(`
        INSERT INTO group_circuit_breaker
          (group_id, state, failure_kind, failure_count, open_strikes, opened_at_ms, cooldown_ms, last_error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(group_id) DO UPDATE SET
          state = excluded.state,
          failure_kind = excluded.failure_kind,
          failure_count = excluded.failure_count,
          open_strikes = excluded.open_strikes,
          opened_at_ms = excluded.opened_at_ms,
          cooldown_ms = excluded.cooldown_ms,
          last_error = excluded.last_error
      `);
      this.stmtDelete = this.db.prepare('DELETE FROM group_circuit_breaker WHERE group_id = ?');
      this.loadFromDb();
    }
  }

  private loadFromDb(): void {
    if (!this.db) return;
    const rows = this.db
      .prepare(
        'SELECT group_id, state, failure_kind, failure_count, open_strikes, opened_at_ms, cooldown_ms, last_error FROM group_circuit_breaker',
      )
      .all() as unknown as BreakerRow[];

    for (const row of rows) {
      this.states.set(row.group_id, {
        groupId: row.group_id,
        state: row.state,
        failureKind: row.failure_kind,
        failureCount: row.failure_count,
        openStrikes: row.open_strikes,
        openedAtMs: row.opened_at_ms,
        cooldownMs: row.cooldown_ms,
        probeInFlight: false,
        lastError: row.last_error,
      });
    }
  }

  private persist(rec: GroupCircuitRecord): void {
    if (!this.stmtUpsert || this.closed) return;
    this.stmtUpsert.run(
      rec.groupId,
      rec.state,
      rec.failureKind,
      rec.failureCount,
      rec.openStrikes,
      rec.openedAtMs,
      rec.cooldownMs,
      rec.lastError,
    );
  }

  private getOrCreate(groupId: string): GroupCircuitRecord {
    let rec = this.states.get(groupId);
    if (!rec) {
      rec = createEmptyRecord(groupId);
      this.states.set(groupId, rec);
    }
    return rec;
  }

  updatePolicy(nextPolicy: Partial<BreakerPolicyConfig>): void {
    this.policy = {
      ...this.policy,
      ...nextPolicy,
    };
  }

  getPolicy(): BreakerPolicyConfig {
    return { ...this.policy };
  }

  peekCanExecute(groupId: string): CanExecuteResult {
    const rec = this.states.get(groupId);
    if (!rec || rec.state === 'CLOSED') {
      return {
        allowed: true,
        state: 'CLOSED',
        isProbe: false,
        retryAfterMs: 0,
        failureKind: null,
      };
    }

    const now = this.nowFn();
    if (rec.state === 'OPEN') {
      const openedAt = rec.openedAtMs ?? now;
      const elapsed = Math.max(0, now - openedAt);
      if (elapsed < rec.cooldownMs) {
        return {
          allowed: false,
          state: 'OPEN',
          isProbe: false,
          retryAfterMs: rec.cooldownMs - elapsed,
          failureKind: rec.failureKind,
        };
      }
      return {
        allowed: true,
        state: 'HALF_OPEN',
        isProbe: true,
        retryAfterMs: 0,
        failureKind: rec.failureKind,
      };
    }

    const currentProbes = this.activeProbes.get(groupId) ?? 0;
    if (currentProbes >= this.policy.halfOpenMaxProbes) {
      return {
        allowed: false,
        state: 'HALF_OPEN',
        isProbe: false,
        retryAfterMs: 1_000,
        failureKind: rec.failureKind,
      };
    }

    return {
      allowed: true,
      state: 'HALF_OPEN',
      isProbe: true,
      retryAfterMs: 0,
      failureKind: rec.failureKind,
    };
  }

  canExecute(groupId: string): CanExecuteResult {
    const rec = this.getOrCreate(groupId);
    const now = this.nowFn();

    if (rec.state === 'CLOSED') {
      return {
        allowed: true,
        state: 'CLOSED',
        isProbe: false,
        retryAfterMs: 0,
        failureKind: null,
      };
    }

    if (rec.state === 'OPEN') {
      const openedAt = rec.openedAtMs ?? now;
      const elapsed = Math.max(0, now - openedAt);
      if (elapsed < rec.cooldownMs) {
        return {
          allowed: false,
          state: 'OPEN',
          isProbe: false,
          retryAfterMs: rec.cooldownMs - elapsed,
          failureKind: rec.failureKind,
        };
      }

      // Cooldown elapsed: transition OPEN -> HALF_OPEN and grant a probe slot.
      rec.state = 'HALF_OPEN';
      rec.probeInFlight = true;
      this.activeProbes.set(groupId, 1);
      this.persist(rec);
      return {
        allowed: true,
        state: 'HALF_OPEN',
        isProbe: true,
        retryAfterMs: 0,
        failureKind: rec.failureKind,
      };
    }

    // HALF_OPEN: allow only up to halfOpenMaxProbes concurrent probe(s).
    const currentProbes = this.activeProbes.get(groupId) ?? 0;
    if (currentProbes >= this.policy.halfOpenMaxProbes) {
      return {
        allowed: false,
        state: 'HALF_OPEN',
        isProbe: false,
        retryAfterMs: 1_000,
        failureKind: rec.failureKind,
      };
    }

    this.activeProbes.set(groupId, currentProbes + 1);
    rec.probeInFlight = true;
    return {
      allowed: true,
      state: 'HALF_OPEN',
      isProbe: true,
      retryAfterMs: 0,
      failureKind: rec.failureKind,
    };
  }

  recordRateLimit429(groupId: string, errorMessage?: string): GroupCircuitRecord {
    const rec = this.getOrCreate(groupId);
    const now = this.nowFn();
    const safeError = errorMessage ? redactSensitiveText(errorMessage) : '429 rate limited';

    rec.failureCount += 1;
    rec.lastError = safeError;

    if (rec.state === 'HALF_OPEN' || rec.failureCount >= this.policy.rateLimitThreshold) {
      const exponent = Math.max(0, rec.openStrikes);
      const computedCooldown = Math.min(
        this.policy.rateLimitMaxCooldownMs,
        this.policy.rateLimitCooldownMs * 2 ** exponent,
      );
      rec.state = 'OPEN';
      rec.failureKind = 'rate_limit_429';
      rec.openStrikes += 1;
      rec.openedAtMs = now;
      rec.cooldownMs = computedCooldown;
      rec.probeInFlight = false;
      this.activeProbes.delete(groupId);
    }

    this.persist(rec);
    return cloneRecord(rec);
  }

  recordQuotaExhausted(
    groupId: string,
    errorMessage?: string,
    customCooldownMs?: number,
  ): GroupCircuitRecord {
    const rec = this.getOrCreate(groupId);
    const now = this.nowFn();
    const safeError = errorMessage ? redactSensitiveText(errorMessage) : 'quota exhausted';

    rec.state = 'OPEN';
    rec.failureKind = 'quota_exhausted';
    rec.failureCount += 1;
    rec.openStrikes += 1;
    rec.openedAtMs = now;
    rec.cooldownMs =
      customCooldownMs !== undefined && customCooldownMs > 0
        ? customCooldownMs
        : this.policy.quotaCooldownMs;
    rec.probeInFlight = false;
    rec.lastError = safeError;
    this.activeProbes.delete(groupId);

    this.persist(rec);
    return cloneRecord(rec);
  }

  recordSuccess(groupId: string): GroupCircuitRecord {
    const rec = this.getOrCreate(groupId);
    rec.state = 'CLOSED';
    rec.failureKind = null;
    rec.failureCount = 0;
    rec.openStrikes = 0;
    rec.openedAtMs = null;
    rec.cooldownMs = 0;
    rec.probeInFlight = false;
    rec.lastError = null;
    this.activeProbes.delete(groupId);

    this.persist(rec);
    return cloneRecord(rec);
  }

  getState(groupId: string): GroupCircuitRecord {
    const rec = this.states.get(groupId);
    if (!rec) {
      return createEmptyRecord(groupId);
    }
    const copy = cloneRecord(rec);
    if (copy.state === 'OPEN' && copy.openedAtMs !== null) {
      const elapsed = Math.max(0, this.nowFn() - copy.openedAtMs);
      if (elapsed >= copy.cooldownMs) {
        copy.state = 'HALF_OPEN';
        copy.probeInFlight = false;
      }
    }
    return copy;
  }

  getAllStates(): GroupCircuitRecord[] {
    const out: GroupCircuitRecord[] = [];
    for (const groupId of this.states.keys()) {
      out.push(this.getState(groupId));
    }
    return out;
  }

  reset(groupId?: string): void {
    if (groupId !== undefined) {
      this.states.delete(groupId);
      this.activeProbes.delete(groupId);
      if (this.stmtDelete && !this.closed) {
        this.stmtDelete.run(groupId);
      }
      return;
    }

    this.states.clear();
    this.activeProbes.clear();
    if (this.db && !this.closed) {
      this.db.exec('DELETE FROM group_circuit_breaker');
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ownsDb && this.db) {
      this.db.close();
    }
  }
}
