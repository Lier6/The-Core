import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeMemoryContentHash, type MemoryStore } from './store.ts';

export const DEFAULT_STALE_DAYS = 180;
/** Undo history, next to the lessons it describes. */
export const MAINTENANCE_LOG_FILE = 'maintenance.json';
const MAX_LOGGED_RUNS = 20;

export interface MemoryMaintenanceAction {
  id: string;
  title: string;
  action: 'supersede' | 'archive';
  supersededBy?: string;
}

export interface MemoryMaintenanceResult {
  applied: boolean;
  /** Set when this run changed something and can be undone. */
  runId?: string;
  scanned: number;
  actions: MemoryMaintenanceAction[];
}

interface MaintenanceLog {
  runs: Array<{ runId: string; appliedAt: string; actions: MemoryMaintenanceAction[] }>;
  /** Lessons a user brought back; maintenance leaves them alone from then on. */
  kept: string[];
}

export interface MemoryUndoResult {
  undone: boolean;
  runId?: string;
  appliedAt?: string;
  restored: Array<{ id: string; title: string }>;
  skipped: Array<{ id: string; title: string; reason: string }>;
}

function readLog(store: MemoryStore): MaintenanceLog {
  const file = path.join(store.markdownDir, MAINTENANCE_LOG_FILE);
  if (!fs.existsSync(file)) return { runs: [], kept: [] };
  const log = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<MaintenanceLog>;
  if (!Array.isArray(log.runs) || !Array.isArray(log.kept)) throw new Error(`Invalid ${MAINTENANCE_LOG_FILE}.`);
  return { runs: log.runs, kept: log.kept };
}

function writeLog(store: MemoryStore, log: MaintenanceLog): void {
  const file = path.join(store.markdownDir, MAINTENANCE_LOG_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...log, runs: log.runs.slice(-MAX_LOGGED_RUNS) }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * Merges exact duplicates (same scope and content) and archives unverified, never-reinforced
 * lessons older than `staleDays`. Locked entries are never touched. Nothing is deleted, and an
 * applied run can be reverted with `undoMaintenance`.
 */
export function maintainMemory(
  store: MemoryStore,
  opts: { apply?: boolean; staleDays?: number; nowMs?: number } = {},
): MemoryMaintenanceResult {
  const staleDays = opts.staleDays ?? DEFAULT_STALE_DAYS;
  const cutoff = (opts.nowMs ?? Date.now()) - staleDays * 86_400_000;
  const log = readLog(store);
  const kept = new Set(log.kept);
  const entries = store.list(1000);
  const rank = (e: (typeof entries)[number]) =>
    (e.locked ? 8 : 0) + (e.verified ? 4 : 0) + Math.min(3, e.reinforceCount ?? 0) + e.importance;
  const ordered = [...entries].sort((a, b) => rank(b) - rank(a) || b.updatedAt.localeCompare(a.updatedAt));

  const keepers = new Map<string, string>();
  const actions: MemoryMaintenanceAction[] = [];
  for (const entry of ordered) {
    const key = `${entry.scope}\u0000${computeMemoryContentHash(entry.content)}`;
    const keeper = keepers.get(key);
    if (!keeper) keepers.set(key, entry.id);
    if (entry.locked || kept.has(entry.id)) continue;
    if (keeper) {
      actions.push({ id: entry.id, title: entry.title, action: 'supersede', supersededBy: keeper });
    } else if (!entry.verified && !(entry.reinforceCount ?? 0) && Date.parse(entry.updatedAt) < cutoff) {
      actions.push({ id: entry.id, title: entry.title, action: 'archive' });
    }
  }

  let runId: string | undefined;
  if (opts.apply && actions.length > 0) {
    runId = `maint_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    // Logged first, so a run that fails halfway can still be undone.
    log.runs.push({ runId, appliedAt: new Date().toISOString(), actions });
    writeLog(store, log);
    for (const item of actions) {
      if (item.action === 'supersede') store.supersede(item.id, item.supersededBy);
      else store.archive(item.id);
    }
  }
  return { applied: Boolean(opts.apply), ...(runId ? { runId } : {}), scanned: entries.length, actions };
}

/** Reverts the latest applied run. Lessons changed since then keep their newer state. */
export function undoMaintenance(store: MemoryStore): MemoryUndoResult {
  const log = readLog(store);
  const run = log.runs.at(-1);
  if (!run) return { undone: false, restored: [], skipped: [] };
  const restored: MemoryUndoResult['restored'] = [];
  const skipped: MemoryUndoResult['skipped'] = [];
  for (const { id, title, action, supersededBy } of run.actions) {
    const entry = store.getById(id);
    const untouched = action === 'archive'
      ? entry?.status === 'archived'
      : entry?.status === 'superseded' && entry.supersededBy === supersededBy;
    if (!entry || !untouched || entry.locked) {
      skipped.push({ id, title, reason: !entry ? 'missing' : entry.locked ? 'locked' : 'changed' });
      continue;
    }
    store.setStatus(id, 'active');
    restored.push({ id, title });
  }
  log.runs.pop();
  log.kept = [...new Set([...log.kept, ...restored.map((r) => r.id)])];
  writeLog(store, log);
  return { undone: true, runId: run.runId, appliedAt: run.appliedAt, restored, skipped };
}
