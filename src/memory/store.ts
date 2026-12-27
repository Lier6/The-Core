import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  assertNoSecretLeak,
  assertPathWithinRoot,
  detectSecretPatterns,
  SafetyError,
} from '../safety/guard.ts';
import {
  assertMemoryNotLocked,
  isMemoryLocked,
  isPathInLockedMemoryDir,
  LOCKED_MEMORY_DIR,
  assertValidMemoryId,
  DEFAULT_MEMORY_SCOPE,
  normalizeMemoryScope,
  normalizeMemoryStatus,
  parseMemoryMarkdown,
  slugifyId,
  writeMemoryMarkdownAtomic,
  type MemoryEntry,
  type MemoryStatus,
} from './markdown.ts';
import { computeEffectiveMemoryScore, scoreImportance } from './scorer.ts';

export type SearchStrategy = 'fts5' | 'fts5_or' | 'like_fallback' | 'recent';

export interface MemorySearchHit {
  entry: MemoryEntry;
  score: number;
  effectiveScore?: number;
  filePath: string;
}

export interface MemorySearchResult {
  hits: MemorySearchHit[];
  strategy: SearchStrategy;
  query: string;
}

export interface SaveMemoryInput {
  id?: string;
  title: string;
  content: string;
  tags?: readonly string[];
  verified?: boolean;
  source?: string;
  scope?: string;
  reinforceOnDuplicate?: boolean;
  explicitImportance?: number;
  allowOverwrite?: boolean;
}

export interface ReinforceMemoryResult {
  ok: true;
  id: string;
  reinforceCount: number;
  entry: MemoryEntry;
  filePath: string;
}

export interface MemoryDuplicateMatch {
  id: string;
  title: string;
  filePath: string;
}

export type SaveMemoryResult =
  | {
      saved: true;
      status: 'created' | 'updated';
      contentHash: string;
      entry: MemoryEntry;
      filePath: string;
      importance: number;
      factors: Record<string, number>;
    }
  | {
      saved: false;
      status: 'duplicate';
      duplicateOf: MemoryDuplicateMatch;
      contentHash: string;
      importance: number;
      factors: Record<string, number>;
      reason: string;
      reinforced?: boolean;
      reinforceCount?: number;
    }
  | {
      saved: false;
      status: 'skipped';
      importance: number;
      factors: Record<string, number>;
      reason: string;
    };

export interface MemoryDuplicateGroup {
  contentHash: string;
  entries: Array<{ id: string; title: string; filePath: string }>;
}

export interface UpdateMemoryStatusResult {
  ok: true;
  updated: true;
  id: string;
  previousStatus: MemoryStatus;
  status: MemoryStatus;
  supersededBy?: string;
  promotedSkill?: string;
  entry: MemoryEntry;
  filePath: string;
}

export interface UnlockMemoryOptions {
  confirmId: string;
  reason: string;
  allowUnlock?: boolean;
}

export interface UnlockMemoryResult {
  ok: true;
  unlocked: true;
  id: string;
  reason: string;
  filePath: string;
}

export interface MemoryDriftReport {
  markdownDir: string;
  markdownDirExists: boolean;
  indexPath: string;
  indexExists: boolean;
  indexError?: string;
  markdownCount: number;
  activeCount: number;
  archivedCount: number;
  supersededCount: number;
  promotedCount: number;
  lockedCount: number;
  shadowedLockedIds: string[];
  indexCount: number;
  ftsCount: number;
  verifiedCount: number;
  unverifiedCount: number;
  latestUpdatedAt: string | null;
  topTags: Array<{ tag: string; count: number }>;
  invalidMarkdownFiles: string[];
  secretLeakFiles: string[];
  duplicateGroups: MemoryDuplicateGroup[];
  missingInIndex: string[];
  orphanedInIndex: string[];
  staleInIndex: string[];
  ftsCountMismatch: boolean;
  inSync: boolean;
}

export interface RebuildResult {
  indexedCount: number;
  skippedFiles: string[];
}

export interface MemoryStoreOptions {
  rootDir: string;
  markdownDir?: string;
  indexPath?: string;
  minImportance?: number;
}

interface MemoryRow {
  id: string;
  title: string;
  tags: string;
  content: string;
  importance: number;
  verified: number;
  locked?: number;
  status?: string;
  scope?: string;
  reinforce_count?: number;
  superseded_by?: string | null;
  promoted_skill?: string | null;
  source: string;
  created_at: string;
  updated_at: string;
  file_path: string;
  rank?: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  tags TEXT NOT NULL,
  content TEXT NOT NULL,
  importance REAL NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  locked INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  scope TEXT NOT NULL DEFAULT 'global',
  reinforce_count INTEGER NOT NULL DEFAULT 0,
  superseded_by TEXT,
  promoted_skill TEXT,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  file_path TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  id UNINDEXED,
  title,
  tags,
  content,
  tokenize = 'unicode61'
);
`;

function rowToEntry(row: MemoryRow, markdownDir?: string, hasLockedColumn = true): MemoryEntry {
  let tags: string[] = [];
  try {
    const parsed = JSON.parse(row.tags) as unknown;
    if (Array.isArray(parsed)) {
      tags = parsed.filter((t): t is string => typeof t === 'string');
    }
  } catch {
    tags = row.tags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const status = normalizeMemoryStatus(row.status);
  let scope = DEFAULT_MEMORY_SCOPE;
  if (typeof row.scope === 'string' && row.scope.trim()) {
    try {
      scope = normalizeMemoryScope(row.scope);
    } catch {
      scope = DEFAULT_MEMORY_SCOPE;
    }
  }
  const reinforceCount =
    typeof row.reinforce_count === 'number' && Number.isFinite(row.reinforce_count) && row.reinforce_count > 0
      ? Math.floor(row.reinforce_count)
      : 0;
  const supersededBy =
    typeof row.superseded_by === 'string' && row.superseded_by.trim()
      ? row.superseded_by.trim()
      : undefined;
  const promotedSkill =
    typeof row.promoted_skill === 'string' && row.promoted_skill.trim()
      ? row.promoted_skill.trim()
      : undefined;
  const locked = hasLockedColumn
    ? row.locked === 1
    : Boolean(markdownDir && row.file_path && isPathInLockedMemoryDir(markdownDir, row.file_path));
  return {
    id: row.id,
    title: row.title,
    tags,
    importance: row.importance,
    verified: row.verified === 1,
    locked,
    status,
    scope,
    reinforceCount,
    ...(supersededBy ? { supersededBy } : {}),
    ...(promotedSkill ? { promotedSkill } : {}),
    source: row.source,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    content: row.content,
  };
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, '\\$&');
}

export function extractSafeQueryTokens(rawQuery: string): string[] {
  const matches = rawQuery.match(/[\p{L}\p{N}_]+/gu);
  if (!matches) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of matches) {
    const lower = tok.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(tok);
    }
  }
  return out;
}

/**
 * Converts arbitrary user input into a syntax-safe FTS5 MATCH expression.
 * Wraps every Unicode token in double quotes so operators (AND/OR/NOT/NEAR)
 * and punctuation never crash SQLite FTS5. Returns null when no safe tokens exist.
 */
export function buildSafeFtsQuery(
  rawQuery: string,
  operator: 'AND' | 'OR' = 'AND',
): string | null {
  const tokens = extractSafeQueryTokens(rawQuery);
  if (tokens.length === 0) {
    return null;
  }
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"`).join(` ${operator} `);
}

/**
 * Normalizes memory body text for deterministic duplicate detection.
 */
export function normalizeMemoryContent(content: string): string {
  return content
    .replace(/\r\n/g, '\n')
    .trim()
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .toLowerCase();
}

/**
 * Computes a SHA-256 hex digest of normalized memory content.
 */
export function computeMemoryContentHash(content: string): string {
  const normalized = normalizeMemoryContent(content);
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/** Lists lesson files; locked copies take precedence and shadowed unlocked filenames are reported. */
function listMemoryFiles(markdownDir: string): {
  files: Array<{ name: string; filePath: string; locked: boolean }>;
  shadowedLockedIds: string[];
} {
  const files: Array<{ name: string; filePath: string; locked: boolean }> = [];
  const shadowedLockedIds: string[] = [];
  const lockedNames = new Set<string>();

  const lockedDir = path.join(markdownDir, LOCKED_MEMORY_DIR);
  if (fs.existsSync(lockedDir)) {
    for (const dirEntry of fs.readdirSync(lockedDir, { withFileTypes: true })) {
      if (!dirEntry.isFile()) continue;
      if (dirEntry.name.startsWith('.')) continue;
      if (!dirEntry.name.toLowerCase().endsWith('.md')) continue;
      lockedNames.add(dirEntry.name.toLowerCase());
      files.push({
        name: dirEntry.name,
        filePath: path.join(lockedDir, dirEntry.name),
        locked: true,
      });
    }
  }

  for (const dirEntry of fs.readdirSync(markdownDir, { withFileTypes: true })) {
    if (!dirEntry.isFile()) continue;
    if (dirEntry.name.startsWith('.')) continue;
    if (!dirEntry.name.toLowerCase().endsWith('.md')) continue;
    if (lockedNames.has(dirEntry.name.toLowerCase())) {
      shadowedLockedIds.push(path.basename(dirEntry.name, path.extname(dirEntry.name)));
      continue;
    }
    files.push({
      name: dirEntry.name,
      filePath: path.join(markdownDir, dirEntry.name),
      locked: false,
    });
  }

  return { files, shadowedLockedIds };
}

/**
 * Opens an existing SQLite database strictly read-only without creating WAL/SHM sidecar files.
 * Uses `immutable=1` URI mode when no active non-empty WAL file is present.
 */
export function openSqliteReadOnlyNoSideEffects(dbPath: string): DatabaseSync {
  const resolved = path.resolve(dbPath);
  const walPath = `${resolved}-wal`;
  const hasActiveWal = fs.existsSync(walPath) && fs.statSync(walPath).size > 0;
  if (!hasActiveWal) {
    const uri = `${pathToFileURL(resolved).href}?mode=ro&immutable=1`;
    return new DatabaseSync(uri, { readOnly: true });
  }
  return new DatabaseSync(resolved, { readOnly: true });
}

/**
 * Inspects canonical Markdown memory files and the SQLite FTS5 index strictly read-only.
 * Never creates directories, database files, or WAL/SHM sidecars.
 */
export function inspectMemoryDriftReadOnly(opts: {
  rootDir: string;
  markdownDir?: string;
  indexPath?: string;
}): MemoryDriftReport {
  const rootDir = path.resolve(opts.rootDir);
  const markdownDir = path.resolve(opts.markdownDir ?? path.join(rootDir, 'data', 'memory'));
  const indexPath = path.resolve(opts.indexPath ?? path.join(markdownDir, 'index.sqlite'));

  const markdownDirExists = fs.existsSync(markdownDir);
  const indexExists = fs.existsSync(indexPath);

  const mdEntries: Array<{ entry: MemoryEntry; filePath: string; contentHash: string; locked: boolean }> = [];
  const invalidMarkdownFiles: string[] = [];
  const secretLeakFiles: string[] = [];
  const tagCounts = new Map<string, number>();
  const hashGroups = new Map<string, Array<{ id: string; title: string; filePath: string }>>();
  let verifiedCount = 0;
  let unverifiedCount = 0;
  let activeCount = 0;
  let archivedCount = 0;
  let supersededCount = 0;
  let promotedCount = 0;
  let lockedCount = 0;
  let shadowedLockedIds: string[] = [];
  let latestUpdatedAt: string | null = null;

  if (markdownDirExists) {
    let files: Array<{ name: string; filePath: string; locked: boolean }> = [];
    try {
      const listed = listMemoryFiles(markdownDir);
      files = listed.files;
      shadowedLockedIds = listed.shadowedLockedIds;
    } catch {
      invalidMarkdownFiles.push(path.basename(markdownDir));
    }

    for (const dirEntry of files) {
      const filePath = dirEntry.filePath;
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        if (detectSecretPatterns(raw).length > 0) {
          secretLeakFiles.push(dirEntry.name);
          continue;
        }
        const fallbackId = path.basename(dirEntry.name, path.extname(dirEntry.name));
        const entry = parseMemoryMarkdown(raw, fallbackId);
        const status = normalizeMemoryStatus(entry.status);
        const contentHash = computeMemoryContentHash(entry.content);
        mdEntries.push({
          entry: { ...entry, status, locked: dirEntry.locked },
          filePath,
          contentHash,
          locked: dirEntry.locked,
        });

        if (dirEntry.locked) {
          lockedCount += 1;
        }

        if (status === 'archived') {
          archivedCount += 1;
        } else if (status === 'superseded') {
          supersededCount += 1;
        } else if (status === 'promoted_to_skill') {
          promotedCount += 1;
        } else {
          activeCount += 1;
        }

        if (entry.verified) {
          verifiedCount += 1;
        } else {
          unverifiedCount += 1;
        }

        if (!latestUpdatedAt || entry.updatedAt > latestUpdatedAt) {
          latestUpdatedAt = entry.updatedAt;
        }

        for (const tag of entry.tags) {
          const clean = tag.trim().toLowerCase();
          if (clean) {
            tagCounts.set(clean, (tagCounts.get(clean) ?? 0) + 1);
          }
        }

        if (status === 'active') {
          const bucket = hashGroups.get(contentHash) ?? [];
          bucket.push({ id: entry.id, title: entry.title, filePath });
          hashGroups.set(contentHash, bucket);
        }
      } catch {
        invalidMarkdownFiles.push(dirEntry.name);
      }
    }
  }

  const duplicateGroups: MemoryDuplicateGroup[] = [];
  for (const [contentHash, entries] of hashGroups.entries()) {
    if (entries.length > 1) {
      duplicateGroups.push({ contentHash, entries });
    }
  }

  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([tag, count]) => ({ tag, count }));

  const mdById = new Map<string, { entry: MemoryEntry; contentHash: string; locked: boolean }>();
  for (const item of mdEntries) {
    mdById.set(item.entry.id, { entry: item.entry, contentHash: item.contentHash, locked: item.locked });
  }

  let indexCount = 0;
  let ftsCount = 0;
  let indexError: string | undefined;
  const missingInIndex: string[] = [];
  const orphanedInIndex: string[] = [];
  const staleInIndex: string[] = [];

  if (indexExists) {
    let db: DatabaseSync | undefined;
    try {
      db = openSqliteReadOnlyNoSideEffects(indexPath);
      const colRows = db.prepare('PRAGMA table_info(memory_entries)').all() as unknown as Array<{
        name: string;
      }>;
      const colNames = new Set(colRows.map((c) => c.name));
      const hasStatusCol = colNames.has('status');
      const hasLockedCol = colNames.has('locked');
      const hasSupersededByCol = colNames.has('superseded_by');
      const hasPromotedSkillCol = colNames.has('promoted_skill');

      const selectSql = `SELECT id, title, content, file_path${hasStatusCol ? ', status' : ''}${hasLockedCol ? ', locked' : ''}${hasSupersededByCol ? ', superseded_by' : ''}${hasPromotedSkillCol ? ', promoted_skill' : ''} FROM memory_entries`;
      const rows = db.prepare(selectSql).all() as unknown as Array<{
        id: string;
        title: string;
        content: string;
        file_path?: string;
        status?: string;
        locked?: number;
        superseded_by?: string | null;
        promoted_skill?: string | null;
      }>;
      const ftsRow = db.prepare('SELECT COUNT(*) AS cnt FROM memory_fts').get() as
        | { cnt: number }
        | undefined;
      indexCount = rows.length;
      ftsCount = ftsRow?.cnt ?? 0;

      const idxById = new Map<
        string,
        {
          title: string;
          contentHash: string;
          status: MemoryStatus;
          locked: boolean;
          supersededBy: string | null;
          promotedSkill: string | null;
        }
      >();
      for (const row of rows) {
        const idxLocked = hasLockedCol
          ? row.locked === 1
          : Boolean(row.file_path && isPathInLockedMemoryDir(markdownDir, row.file_path));
        idxById.set(row.id, {
          title: row.title,
          contentHash: computeMemoryContentHash(row.content),
          status: normalizeMemoryStatus(row.status),
          locked: idxLocked,
          supersededBy:
            typeof row.superseded_by === 'string' && row.superseded_by.trim()
              ? row.superseded_by.trim()
              : null,
          promotedSkill:
            typeof row.promoted_skill === 'string' && row.promoted_skill.trim()
              ? row.promoted_skill.trim()
              : null,
        });
        if (!mdById.has(row.id)) {
          orphanedInIndex.push(row.id);
        }
      }

      for (const [id, mdItem] of mdById.entries()) {
        const idxItem = idxById.get(id);
        const mdStatus = normalizeMemoryStatus(mdItem.entry.status);
        const mdSupersededBy = mdItem.entry.supersededBy?.trim() || null;
        const mdPromotedSkill = mdItem.entry.promotedSkill?.trim() || null;
        if (!idxItem) {
          missingInIndex.push(id);
        } else if (
          idxItem.title !== mdItem.entry.title ||
          idxItem.contentHash !== mdItem.contentHash ||
          idxItem.status !== mdStatus ||
          idxItem.locked !== mdItem.locked ||
          idxItem.supersededBy !== mdSupersededBy ||
          idxItem.promotedSkill !== mdPromotedSkill
        ) {
          staleInIndex.push(id);
        }
      }
    } catch (err) {
      indexError = err instanceof Error ? err.message : String(err);
    } finally {
      db?.close();
    }
  } else if (mdEntries.length > 0) {
    missingInIndex.push(...mdById.keys());
  }

  const ftsCountMismatch = indexExists && !indexError ? ftsCount !== indexCount : false;
  const hasCorpusIssue = invalidMarkdownFiles.length > 0 || secretLeakFiles.length > 0;
  const inSync =
    !indexError &&
    !hasCorpusIssue &&
    ((mdEntries.length === 0 && !indexExists) ||
      (indexExists &&
        missingInIndex.length === 0 &&
        orphanedInIndex.length === 0 &&
        staleInIndex.length === 0 &&
        !ftsCountMismatch));

  return {
    markdownDir,
    markdownDirExists,
    indexPath,
    indexExists,
    ...(indexError ? { indexError } : {}),
    markdownCount: mdEntries.length,
    activeCount,
    archivedCount,
    supersededCount,
    promotedCount,
    lockedCount,
    shadowedLockedIds,
    indexCount,
    ftsCount,
    verifiedCount,
    unverifiedCount,
    latestUpdatedAt,
    topTags,
    invalidMarkdownFiles,
    secretLeakFiles,
    duplicateGroups,
    missingInIndex,
    orphanedInIndex,
    staleInIndex,
    ftsCountMismatch,
    inSync,
  };
}

/**
 * Markdown-canonical memory store backed by a rebuildable node:sqlite FTS5 (BM25) index.
 * Includes importance scoring (0..1) and automatic FTS5 safe fallback to SQL LIKE.
 */
export class MemoryStore {
  readonly rootDir: string;
  readonly markdownDir: string;
  readonly indexPath: string;
  readonly minImportance: number;
  private readonly db: DatabaseSync;
  private hasLockedColumn = true;
  private closed = false;

  constructor(opts: MemoryStoreOptions) {
    this.rootDir = path.resolve(opts.rootDir);
    this.markdownDir = path.resolve(
      opts.markdownDir ?? path.join(this.rootDir, 'data', 'memory'),
    );
    this.indexPath =
      opts.indexPath === ':memory:'
        ? ':memory:'
        : path.resolve(opts.indexPath ?? path.join(this.markdownDir, 'index.sqlite'));
    this.minImportance = opts.minImportance ?? 0.3;

    fs.mkdirSync(this.markdownDir, { recursive: true });
    if (this.indexPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.indexPath), { recursive: true });
    }

    this.db = new DatabaseSync(this.indexPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
    this.ensureLifecycleColumns();
  }

  private ensureLifecycleColumns(): void {
    const colRows = this.db
      .prepare('PRAGMA table_info(memory_entries)')
      .all() as unknown as Array<{ name: string }>;
    const colNames = new Set(colRows.map((c) => c.name));
    if (!colNames.has('status')) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN status TEXT NOT NULL DEFAULT 'active';");
    }
    if (!colNames.has('locked')) {
      try {
        this.db.exec('ALTER TABLE memory_entries ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;');
        this.hasLockedColumn = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/readonly|read-only/i.test(msg)) {
          this.hasLockedColumn = false;
        } else {
          throw err;
        }
      }
    }
    if (this.hasLockedColumn) {
      try {
        const rows = this.db
          .prepare('SELECT id, file_path FROM memory_entries WHERE locked = 0')
          .all() as unknown as Array<{ id: string; file_path: string }>;
        const toLock = rows.filter(
          (r) => typeof r.file_path === 'string' && isPathInLockedMemoryDir(this.markdownDir, r.file_path),
        );
        if (toLock.length > 0) {
          const stmt = this.db.prepare('UPDATE memory_entries SET locked = 1 WHERE id = ?');
          for (const row of toLock) {
            stmt.run(row.id);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/readonly|read-only/i.test(msg)) {
          throw err;
        }
      }
    }
    if (!colNames.has('scope')) {
      this.db.exec("ALTER TABLE memory_entries ADD COLUMN scope TEXT NOT NULL DEFAULT 'global';");
    }
    if (!colNames.has('reinforce_count')) {
      this.db.exec('ALTER TABLE memory_entries ADD COLUMN reinforce_count INTEGER NOT NULL DEFAULT 0;');
    }
    if (!colNames.has('superseded_by')) {
      this.db.exec('ALTER TABLE memory_entries ADD COLUMN superseded_by TEXT;');
    }
    if (!colNames.has('promoted_skill')) {
      this.db.exec('ALTER TABLE memory_entries ADD COLUMN promoted_skill TEXT;');
    }
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  private upsertIndexRow(entry: MemoryEntry, filePath: string): void {
    const tagsJson = JSON.stringify(entry.tags);
    const tagsText = entry.tags.join(' ');
    const status = normalizeMemoryStatus(entry.status);
    const scope = normalizeMemoryScope(entry.scope);
    const isLocked = isPathInLockedMemoryDir(this.markdownDir, filePath) ? 1 : 0;
    const reinforceCount =
      typeof entry.reinforceCount === 'number' && Number.isFinite(entry.reinforceCount) && entry.reinforceCount > 0
        ? Math.floor(entry.reinforceCount)
        : 0;
    const supersededBy = entry.supersededBy?.trim() || null;
    const promotedSkill = entry.promotedSkill?.trim() || null;

    this.db
      .prepare(`
        INSERT INTO memory_entries
          (id, title, tags, content, importance, verified, locked, status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          title = excluded.title,
          tags = excluded.tags,
          content = excluded.content,
          importance = excluded.importance,
          verified = excluded.verified,
          locked = excluded.locked,
          status = excluded.status,
          scope = excluded.scope,
          reinforce_count = excluded.reinforce_count,
          superseded_by = excluded.superseded_by,
          promoted_skill = excluded.promoted_skill,
          source = excluded.source,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          file_path = excluded.file_path
      `)
      .run(
        entry.id,
        entry.title,
        tagsJson,
        entry.content,
        entry.importance,
        entry.verified ? 1 : 0,
        isLocked,
        status,
        scope,
        reinforceCount,
        supersededBy,
        promotedSkill,
        entry.source,
        entry.createdAt,
        entry.updatedAt,
        filePath,
      );

    this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(entry.id);
    this.db
      .prepare('INSERT INTO memory_fts (id, title, tags, content) VALUES (?, ?, ?, ?)')
      .run(entry.id, entry.title, tagsText, entry.content);
  }

  findByContentHash(contentHash: string, scopeFilter?: string): MemoryDuplicateMatch | null {
    const normalizedFilter = scopeFilter !== undefined ? normalizeMemoryScope(scopeFilter) : undefined;
    const seenIds = new Set<string>();
    const rows = this.db
      .prepare('SELECT id, title, content, status, scope, file_path FROM memory_entries')
      .all() as unknown as Array<{
      id: string;
      title: string;
      content: string;
      status?: string;
      scope?: string;
      file_path: string;
    }>;

    for (const row of rows) {
      seenIds.add(row.id);
      if (normalizeMemoryStatus(row.status) !== 'active') continue;
      if (normalizedFilter !== undefined && normalizeMemoryScope(row.scope) !== normalizedFilter) continue;
      if (computeMemoryContentHash(row.content) === contentHash) {
        return {
          id: row.id,
          title: row.title,
          filePath: row.file_path,
        };
      }
    }

    if (fs.existsSync(this.markdownDir)) {
      for (const dirEntry of listMemoryFiles(this.markdownDir).files) {
        const filePath = dirEntry.filePath;
        try {
          const raw = fs.readFileSync(filePath, 'utf8');
          const fallbackId = path.basename(dirEntry.name, path.extname(dirEntry.name));
          const parsed = parseMemoryMarkdown(raw, fallbackId);
          if (seenIds.has(parsed.id)) continue;
          if (normalizeMemoryStatus(parsed.status) !== 'active') continue;
          if (normalizedFilter !== undefined && normalizeMemoryScope(parsed.scope) !== normalizedFilter) continue;
          if (computeMemoryContentHash(parsed.content) === contentHash) {
            return {
              id: parsed.id,
              title: parsed.title,
              filePath,
            };
          }
        } catch {
          // Ignore unreadable/corrupt markdown files during duplicate scan.
        }
      }
    }

    return null;
  }

  save(input: SaveMemoryInput): SaveMemoryResult {
    const title = input.title.trim();
    const content = input.content.trim();
    const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
    const scope = normalizeMemoryScope(input.scope);

    assertNoSecretLeak(title, 'memory.title');
    assertNoSecretLeak(content, 'memory.content');
    for (const tag of tags) {
      assertNoSecretLeak(tag, 'memory.tag');
    }

    const scored = scoreImportance({
      title,
      content,
      tags,
      verified: input.verified,
      explicitScore: input.explicitImportance,
    });

    if (scored.score < this.minImportance) {
      return {
        saved: false,
        status: 'skipped',
        importance: scored.score,
        factors: scored.factors,
        reason: `Importance score ${scored.score} is below minimum threshold ${this.minImportance}.`,
      };
    }

    const contentHash = computeMemoryContentHash(content);
    const duplicate = this.findByContentHash(contentHash, scope);
    if (duplicate) {
      if (input.reinforceOnDuplicate === true && !this.isLocked(duplicate.id)) {
        const reinforced = this.reinforce(duplicate.id);
        return {
          saved: false,
          status: 'duplicate',
          duplicateOf: duplicate,
          contentHash,
          importance: scored.score,
          factors: scored.factors,
          reason: `Duplicate content matches existing memory "${duplicate.id}" (reinforced x${reinforced.reinforceCount}).`,
          reinforced: true,
          reinforceCount: reinforced.reinforceCount,
        };
      }
      return {
        saved: false,
        status: 'duplicate',
        duplicateOf: duplicate,
        contentHash,
        importance: scored.score,
        factors: scored.factors,
        reason: `Duplicate content matches existing memory "${duplicate.id}".`,
      };
    }

    let id: string;
    let existing: MemoryEntry | null = null;
    if (input.id) {
      id = assertValidMemoryId(input.id);
      existing = this.getById(id);
    } else {
      const baseId = slugifyId(title);
      const indexedExisting = this.getById(baseId);
      const diskCollision =
        fs.existsSync(path.join(this.markdownDir, `${baseId}.md`)) || this.isLocked(baseId);
      if ((indexedExisting || diskCollision) && input.allowOverwrite !== true) {
        const suffix = `-${contentHash.slice(0, 6)}`;
        const prefix = baseId.slice(0, 64 - suffix.length).replace(/-+$/, '') || 'memory';
        id = assertValidMemoryId(`${prefix}${suffix}`);
        existing = this.getById(id);
      } else {
        id = baseId;
        existing = indexedExisting;
      }
    }

    const nowIso = new Date().toISOString();
    const status: 'created' | 'updated' = existing ? 'updated' : 'created';

    const entry: MemoryEntry = {
      id,
      title,
      tags,
      importance: scored.score,
      verified: Boolean(input.verified),
      status: 'active',
      scope,
      reinforceCount: existing?.reinforceCount ?? 0,
      source: (input.source ?? 'local').trim() || 'local',
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      content,
    };

    const filePath = writeMemoryMarkdownAtomic(this.markdownDir, entry);
    this.upsertIndexRow(entry, filePath);

    return {
      saved: true,
      status,
      contentHash,
      entry,
      filePath,
      importance: scored.score,
      factors: scored.factors,
    };
  }

  rebuildFromMarkdown(): RebuildResult {
    fs.mkdirSync(this.markdownDir, { recursive: true });
    const parsedEntries: Array<{ entry: MemoryEntry; filePath: string }> = [];
    const skippedFiles: string[] = [];

    for (const dirEntry of listMemoryFiles(this.markdownDir).files) {
      const filePath = dirEntry.filePath;
      try {
        const raw = fs.readFileSync(filePath, 'utf8');
        assertNoSecretLeak(raw, dirEntry.name);
        const fallbackId = path.basename(dirEntry.name, path.extname(dirEntry.name));
        const entry = parseMemoryMarkdown(raw, fallbackId);
        parsedEntries.push({ entry: { ...entry, locked: dirEntry.locked }, filePath });
      } catch {
        skippedFiles.push(dirEntry.name);
      }
    }

    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM memory_fts; DELETE FROM memory_entries;');
      for (const item of parsedEntries) {
        this.upsertIndexRow(item.entry, item.filePath);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      indexedCount: parsedEntries.length,
      skippedFiles,
    };
  }

  setStatus(
    id: string,
    nextStatus: MemoryStatus,
    opts?: { supersededBy?: string; promotedSkill?: string },
  ): UpdateMemoryStatusResult {
    const safeId = assertValidMemoryId(id);
    const filePath = assertPathWithinRoot(this.markdownDir, `${safeId}.md`);
    assertMemoryNotLocked(this.markdownDir, safeId);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Memory entry "${safeId}" not found.`);
    }

    let safeSupersededBy: string | undefined;
    if (opts?.supersededBy !== undefined && opts.supersededBy.trim() !== '') {
      safeSupersededBy = assertValidMemoryId(opts.supersededBy);
      if (safeSupersededBy === safeId) {
        throw new Error(`Memory entry "${safeId}" cannot supersede itself.`);
      }
    }

    let safePromotedSkill: string | undefined;
    if (opts?.promotedSkill !== undefined && opts.promotedSkill.trim() !== '') {
      const candidateSlug = opts.promotedSkill.trim();
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(candidateSlug)) {
        throw new Error(
          `Invalid skill slug "${candidateSlug}" (expected lowercase alphanumeric with hyphens, 1-64 chars).`,
        );
      }
      safePromotedSkill = candidateSlug;
    }

    const raw = fs.readFileSync(filePath, 'utf8');
    assertNoSecretLeak(raw, `memory:${safeId}`);
    const current = parseMemoryMarkdown(raw, safeId);
    const previousStatus = normalizeMemoryStatus(current.status);
    const status = normalizeMemoryStatus(nextStatus);
    const nowIso = new Date().toISOString();

    const updatedEntry: MemoryEntry = {
      ...current,
      id: safeId,
      status,
      ...(status === 'superseded' && safeSupersededBy ? { supersededBy: safeSupersededBy } : {}),
      ...(status === 'promoted_to_skill' && safePromotedSkill
        ? { promotedSkill: safePromotedSkill }
        : {}),
      updatedAt: nowIso,
    };
    if (status !== 'superseded' || !safeSupersededBy) {
      delete updatedEntry.supersededBy;
    }
    if (status !== 'promoted_to_skill' || !safePromotedSkill) {
      delete updatedEntry.promotedSkill;
    }

    const writtenPath = writeMemoryMarkdownAtomic(this.markdownDir, updatedEntry);
    this.upsertIndexRow(updatedEntry, writtenPath);

    return {
      ok: true,
      updated: true,
      id: safeId,
      previousStatus,
      status,
      ...(updatedEntry.supersededBy ? { supersededBy: updatedEntry.supersededBy } : {}),
      ...(updatedEntry.promotedSkill ? { promotedSkill: updatedEntry.promotedSkill } : {}),
      entry: updatedEntry,
      filePath: writtenPath,
    };
  }

  isLocked(id: string): boolean {
    return isMemoryLocked(this.markdownDir, assertValidMemoryId(id));
  }

  /** Moves a lesson into the locked section so automated paths cannot rewrite it. */
  lock(id: string): { ok: true; id: string; locked: true; filePath: string } {
    const safeId = assertValidMemoryId(id);
    const source = assertPathWithinRoot(this.markdownDir, `${safeId}.md`);
    assertMemoryNotLocked(this.markdownDir, safeId);
    if (!fs.existsSync(source)) {
      throw new Error(`Memory entry "${safeId}" not found.`);
    }
    const raw = fs.readFileSync(source, 'utf8');
    assertNoSecretLeak(raw, `memory:${safeId}`);
    const entry = parseMemoryMarkdown(raw, safeId);
    const lockedDir = path.join(this.markdownDir, LOCKED_MEMORY_DIR);
    fs.mkdirSync(lockedDir, { recursive: true });
    const filePath = assertPathWithinRoot(lockedDir, `${safeId}.md`);
    fs.renameSync(source, filePath);
    this.upsertIndexRow({ ...entry, locked: true }, filePath);
    return { ok: true, id: safeId, locked: true, filePath };
  }

  /** Fail-closed operator unlock: disabled by default and requires exact id confirmation + reason. */
  unlock(id: string, opts: UnlockMemoryOptions): UnlockMemoryResult {
    const safeId = assertValidMemoryId(id);
    if (opts.allowUnlock !== true) {
      throw new SafetyError(
        'Unlocking locked lessons is disabled by default. Set explicit operator unlock opt-in (allowUnlock / env var) to unlock.',
      );
    }
    if ((opts.confirmId ?? '').trim() !== safeId) {
      throw new SafetyError(`Unlock confirmation mismatch: expected "${safeId}".`);
    }
    const reason = (opts.reason ?? '').trim();
    if (reason.length < 5) {
      throw new SafetyError('Unlock requires a non-empty reason (at least 5 characters).');
    }
    assertNoSecretLeak(reason, 'memory.unlock.reason');
    if (!isMemoryLocked(this.markdownDir, safeId)) {
      throw new Error(`Memory entry "${safeId}" is not locked.`);
    }
    const lockedDir = path.join(this.markdownDir, LOCKED_MEMORY_DIR);
    const source = assertPathWithinRoot(lockedDir, `${safeId}.md`);
    const dest = assertPathWithinRoot(this.markdownDir, `${safeId}.md`);
    if (fs.existsSync(dest)) {
      throw new SafetyError(
        `Refusing to unlock "${safeId}": an unlocked file already exists at the destination.`,
      );
    }
    const raw = fs.readFileSync(source, 'utf8');
    assertNoSecretLeak(raw, `memory:${safeId}`);
    const entry = parseMemoryMarkdown(raw, safeId);
    fs.renameSync(source, dest);
    this.upsertIndexRow({ ...entry, locked: false }, dest);
    return { ok: true, unlocked: true, id: safeId, reason, filePath: dest };
  }

  private lockedSelectExpr(prefix = ''): string {
    return this.hasLockedColumn ? `${prefix}locked` : '0 AS locked';
  }

  private mapRow(row: MemoryRow): MemoryEntry {
    return rowToEntry(row, this.markdownDir, this.hasLockedColumn);
  }

  listLocked(limit = 200): MemoryEntry[] {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    if (!this.hasLockedColumn) {
      const rows = this.db
        .prepare(`
          SELECT id, title, tags, content, importance, verified, 0 AS locked,
                 status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path
          FROM memory_entries
          ORDER BY importance DESC, updated_at DESC
        `)
        .all() as unknown as MemoryRow[];
      return rows
        .map((row) => this.mapRow(row))
        .filter((e) => e.locked === true)
        .slice(0, safeLimit);
    }
    const rows = this.db
      .prepare(`
        SELECT id, title, tags, content, importance, verified, locked,
               status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path
        FROM memory_entries
        WHERE locked = 1
        ORDER BY importance DESC, updated_at DESC
        LIMIT ?
      `)
      .all(safeLimit) as unknown as MemoryRow[];
    return rows.map((row) => this.mapRow(row));
  }

  archive(id: string): UpdateMemoryStatusResult {
    return this.setStatus(id, 'archived');
  }

  supersede(id: string, supersededBy?: string): UpdateMemoryStatusResult {
    return this.setStatus(id, 'superseded', supersededBy ? { supersededBy } : undefined);
  }

  promoteToSkill(id: string, skillSlug: string): UpdateMemoryStatusResult {
    const trimmed = skillSlug.trim();
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(trimmed)) {
      throw new Error(
        `Invalid skill slug "${skillSlug}" (expected lowercase alphanumeric with hyphens, 1-64 chars).`,
      );
    }
    return this.setStatus(id, 'promoted_to_skill', { promotedSkill: trimmed });
  }

  reinforce(id: string): ReinforceMemoryResult {
    const safeId = assertValidMemoryId(id);
    const filePath = assertPathWithinRoot(this.markdownDir, `${safeId}.md`);
    assertMemoryNotLocked(this.markdownDir, safeId);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Memory entry "${safeId}" not found.`);
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    assertNoSecretLeak(raw, `memory:${safeId}`);
    const current = parseMemoryMarkdown(raw, safeId);
    const nextCount = (current.reinforceCount ?? 0) + 1;
    const nowIso = new Date().toISOString();
    const updatedEntry: MemoryEntry = {
      ...current,
      id: safeId,
      reinforceCount: nextCount,
      updatedAt: nowIso,
    };
    const writtenPath = writeMemoryMarkdownAtomic(this.markdownDir, updatedEntry);
    this.upsertIndexRow(updatedEntry, writtenPath);
    return {
      ok: true,
      id: safeId,
      reinforceCount: nextCount,
      entry: updatedEntry,
      filePath: writtenPath,
    };
  }

  private buildScopeClause(
    rawScope?: string,
    exactScope = false,
    columnPrefix = '',
  ): { clause: string; params: string[]; preferredScope: string | null } {
    if (!rawScope || !rawScope.trim()) {
      return { clause: '', params: [], preferredScope: null };
    }
    const normalized = normalizeMemoryScope(rawScope);
    const col = `${columnPrefix}scope`;
    if (exactScope || normalized === DEFAULT_MEMORY_SCOPE) {
      return { clause: ` AND ${col} = ?`, params: [normalized], preferredScope: normalized };
    }
    return {
      clause: ` AND ${col} IN (?, ?)`,
      params: [normalized, DEFAULT_MEMORY_SCOPE],
      preferredScope: normalized,
    };
  }

  private decorateAndRankHit(
    entry: MemoryEntry,
    filePath: string,
    baseScore: number,
    nowMs: number,
    preferredScope: string | null,
  ): MemorySearchHit {
    const scored = computeEffectiveMemoryScore(
      {
        importance: entry.importance,
        updatedAt: entry.updatedAt,
        reinforceCount: entry.reinforceCount,
        verified: entry.verified,
        locked: Boolean(entry.locked),
      },
      { nowMs },
    );
    const scopeBoost =
      preferredScope && preferredScope !== DEFAULT_MEMORY_SCOPE && entry.scope === preferredScope ? 0.05 : 0;
    return {
      entry,
      score: baseScore,
      effectiveScore: Math.round(Math.min(1, scored.effectiveScore + scopeBoost) * 1000) / 1000,
      filePath,
    };
  }

  private runFtsSearch(
    ftsQuery: string,
    limit: number,
    minImportance: number,
    includeHistory: boolean,
    scopeFilter: { clause: string; params: string[]; preferredScope: string | null },
    nowMs: number,
  ): MemorySearchHit[] {
    const statusClause = includeHistory ? '' : " AND m.status = 'active'";
    const rows = this.db
      .prepare(`
        SELECT m.id, m.title, m.tags, m.content, m.importance, m.verified, ${this.lockedSelectExpr('m.')},
               m.status, m.scope, m.reinforce_count, m.superseded_by, m.promoted_skill, m.source, m.created_at, m.updated_at, m.file_path,
               bm25(memory_fts) AS rank
        FROM memory_fts
        JOIN memory_entries m ON m.id = memory_fts.id
        WHERE memory_fts MATCH ? AND m.importance >= ?${statusClause}${scopeFilter.clause}
        ORDER BY rank ASC, m.importance DESC, m.updated_at DESC
        LIMIT ?
      `)
      .all(ftsQuery, minImportance, ...scopeFilter.params, Math.max(limit, Math.min(200, limit * 3))) as unknown as MemoryRow[];

    const hits = rows.map((row) =>
      this.decorateAndRankHit(
        this.mapRow(row),
        row.file_path,
        typeof row.rank === 'number' ? row.rank : 0,
        nowMs,
        scopeFilter.preferredScope,
      ),
    );
    hits.sort((a, b) => {
      const aWeighted = a.score - (a.effectiveScore ?? 0) * 0.25;
      const bWeighted = b.score - (b.effectiveScore ?? 0) * 0.25;
      return aWeighted - bWeighted;
    });
    return hits.slice(0, limit);
  }

  private runLikeFallback(
    rawQuery: string,
    limit: number,
    minImportance: number,
    includeHistory: boolean,
    scopeFilter: { clause: string; params: string[]; preferredScope: string | null },
    nowMs: number,
  ): MemorySearchHit[] {
    const trimmed = rawQuery.trim();
    if (!trimmed) return [];
    const pattern = `%${escapeLikePattern(trimmed)}%`;
    const statusClause = includeHistory ? '' : " AND status = 'active'";
    const rows = this.db
      .prepare(`
        SELECT id, title, tags, content, importance, verified, ${this.lockedSelectExpr()},
               status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path
        FROM memory_entries
        WHERE importance >= ?${statusClause}${scopeFilter.clause}
          AND (
            title LIKE ? ESCAPE '\\' OR
            tags LIKE ? ESCAPE '\\' OR
            content LIKE ? ESCAPE '\\'
          )
        ORDER BY importance DESC, updated_at DESC
        LIMIT ?
      `)
      .all(minImportance, ...scopeFilter.params, pattern, pattern, pattern, Math.max(limit, Math.min(200, limit * 3))) as unknown as MemoryRow[];

    const hits = rows.map((row) =>
      this.decorateAndRankHit(this.mapRow(row), row.file_path, row.importance, nowMs, scopeFilter.preferredScope),
    );
    hits.sort((a, b) => (b.effectiveScore ?? 0) - (a.effectiveScore ?? 0) || b.entry.updatedAt.localeCompare(a.entry.updatedAt));
    return hits.slice(0, limit);
  }

  search(
    rawQuery: string,
    opts?: {
      limit?: number;
      minImportance?: number;
      includeArchived?: boolean;
      includeHistory?: boolean;
      scope?: string;
      exactScope?: boolean;
      nowMs?: number;
    },
  ): MemorySearchResult {
    const limit = Math.max(1, Math.min(200, opts?.limit ?? 20));
    const minImp = opts?.minImportance ?? 0;
    const includeHistory = Boolean(opts?.includeArchived || opts?.includeHistory);
    const nowMs = opts?.nowMs ?? Date.now();
    const scopeFilter = this.buildScopeClause(opts?.scope, Boolean(opts?.exactScope));
    const ftsScopeFilter = this.buildScopeClause(opts?.scope, Boolean(opts?.exactScope), 'm.');
    const trimmed = rawQuery.trim();

    if (!trimmed) {
      const statusClause = includeHistory ? '' : " AND status = 'active'";
      const rows = this.db
        .prepare(`
          SELECT id, title, tags, content, importance, verified, ${this.lockedSelectExpr()},
                 status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path
          FROM memory_entries
          WHERE importance >= ?${statusClause}${scopeFilter.clause}
          ORDER BY importance DESC, updated_at DESC
          LIMIT ?
        `)
        .all(minImp, ...scopeFilter.params, Math.max(limit, Math.min(200, limit * 3))) as unknown as MemoryRow[];
      const hits = rows.map((row) =>
        this.decorateAndRankHit(this.mapRow(row), row.file_path, row.importance, nowMs, scopeFilter.preferredScope),
      );
      hits.sort((a, b) => (b.effectiveScore ?? 0) - (a.effectiveScore ?? 0) || b.entry.updatedAt.localeCompare(a.entry.updatedAt));
      return {
        query: rawQuery,
        strategy: 'recent',
        hits: hits.slice(0, limit),
      };
    }

    const andQuery = buildSafeFtsQuery(trimmed, 'AND');
    if (andQuery) {
      try {
        const andHits = this.runFtsSearch(andQuery, limit, minImp, includeHistory, ftsScopeFilter, nowMs);
        if (andHits.length > 0) {
          return { query: rawQuery, strategy: 'fts5', hits: andHits };
        }

        const tokens = extractSafeQueryTokens(trimmed);
        if (tokens.length > 1) {
          const orQuery = buildSafeFtsQuery(trimmed, 'OR');
          if (orQuery) {
            const orHits = this.runFtsSearch(orQuery, limit, minImp, includeHistory, ftsScopeFilter, nowMs);
            if (orHits.length > 0) {
              return { query: rawQuery, strategy: 'fts5_or', hits: orHits };
            }
          }
        }
      } catch {
        // Fall through to safe LIKE fallback on any FTS5 syntax/runtime issue.
        return {
          query: rawQuery,
          strategy: 'like_fallback',
          hits: this.runLikeFallback(trimmed, limit, minImp, includeHistory, scopeFilter, nowMs),
        };
      }
    }

    // Either no safe FTS tokens exist (punctuation-only query) or FTS yielded 0 hits
    // for a query containing special characters (e.g. "C++"): run safe SQL LIKE fallback.
    return {
      query: rawQuery,
      strategy: 'like_fallback',
      hits: this.runLikeFallback(trimmed, limit, minImp, includeHistory, scopeFilter, nowMs),
    };
  }

  getById(id: string): MemoryEntry | null {
    const safeId = assertValidMemoryId(id);
    const row = this.db
      .prepare(`
        SELECT id, title, tags, content, importance, verified, ${this.lockedSelectExpr()},
               status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path
        FROM memory_entries
        WHERE id = ?
      `)
      .get(safeId) as unknown as MemoryRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  list(
    limit = 100,
    opts?: { includeArchived?: boolean; includeHistory?: boolean; scope?: string },
  ): MemoryEntry[] {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    const includeHistory = Boolean(opts?.includeArchived || opts?.includeHistory);
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (!includeHistory) {
      clauses.push("status = 'active'");
    }
    if (opts?.scope?.trim()) {
      clauses.push('scope = ?');
      params.push(normalizeMemoryScope(opts.scope));
    }
    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT id, title, tags, content, importance, verified, ${this.lockedSelectExpr()},
               status, scope, reinforce_count, superseded_by, promoted_skill, source, created_at, updated_at, file_path
        FROM memory_entries
        ${whereClause}
        ORDER BY importance DESC, updated_at DESC
        LIMIT ?
      `)
      .all(...params, safeLimit) as unknown as MemoryRow[];
    return rows.map((row) => this.mapRow(row));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
