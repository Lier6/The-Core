import { computeMemoryContentHash, type MemoryStore } from './store.ts';

export const DEFAULT_STALE_DAYS = 180;

export interface MemoryMaintenanceAction {
  id: string;
  title: string;
  action: 'supersede' | 'archive';
  supersededBy?: string;
}

export interface MemoryMaintenanceResult {
  applied: boolean;
  scanned: number;
  actions: MemoryMaintenanceAction[];
}

/**
 * Merges exact duplicates (same scope and content) and archives unverified, never-reinforced
 * lessons older than `staleDays`. Locked entries are never touched. Nothing is deleted.
 */
export function maintainMemory(
  store: MemoryStore,
  opts: { apply?: boolean; staleDays?: number; nowMs?: number } = {},
): MemoryMaintenanceResult {
  const staleDays = opts.staleDays ?? DEFAULT_STALE_DAYS;
  const cutoff = (opts.nowMs ?? Date.now()) - staleDays * 86_400_000;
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
    if (entry.locked) continue;
    if (keeper) {
      actions.push({ id: entry.id, title: entry.title, action: 'supersede', supersededBy: keeper });
    } else if (!entry.verified && !(entry.reinforceCount ?? 0) && Date.parse(entry.updatedAt) < cutoff) {
      actions.push({ id: entry.id, title: entry.title, action: 'archive' });
    }
  }

  if (opts.apply) {
    for (const item of actions) {
      if (item.action === 'supersede') store.supersede(item.id, item.supersededBy);
      else store.archive(item.id);
    }
  }
  return { applied: Boolean(opts.apply), scanned: entries.length, actions };
}
