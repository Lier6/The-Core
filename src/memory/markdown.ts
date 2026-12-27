import fs from 'node:fs';
import path from 'node:path';
import {
  assertNoSecretLeak,
  assertNotSensitiveWrite,
  assertPathWithinRoot,
  SafetyError,
} from '../safety/guard.ts';

export const MEMORY_STATUSES = ['active', 'archived', 'superseded', 'promoted_to_skill'] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export const DEFAULT_MEMORY_SCOPE = 'global';
export const VALID_MEMORY_SCOPE_RE = /^(global|project:[a-z0-9][a-z0-9._-]{0,63})$/;

export interface MemoryEntry {
  id: string;
  title: string;
  tags: string[];
  importance: number;
  verified: boolean;
  locked?: boolean;
  status?: MemoryStatus;
  scope?: string;
  reinforceCount?: number;
  supersededBy?: string;
  promotedSkill?: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  content: string;
}

export function normalizeMemoryScope(raw?: string): string {
  if (raw === undefined || raw === null) return DEFAULT_MEMORY_SCOPE;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === DEFAULT_MEMORY_SCOPE) return DEFAULT_MEMORY_SCOPE;
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(`Invalid memory scope "${raw}". Expected "global" or "project:<slug>".`);
  }
  const normalized = trimmed.startsWith('project:') ? trimmed : `project:${trimmed}`;
  assertNoSecretLeak(normalized, 'memory.scope');
  if (!VALID_MEMORY_SCOPE_RE.test(normalized)) {
    throw new Error(`Invalid memory scope "${raw}". Expected "global" or "project:<slug>".`);
  }
  return normalized;
}

export function normalizeMemoryStatus(raw?: string): MemoryStatus {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'archived') return 'archived';
  if (normalized === 'superseded') return 'superseded';
  if (normalized === 'promoted_to_skill') return 'promoted_to_skill';
  return 'active';
}

const VALID_ID_RE = /^[a-z0-9][a-z0-9-_]*$/;

/** Subdirectory of the memory dir holding lessons that must never be rewritten. */
export const LOCKED_MEMORY_DIR = 'locked';

export function isPathInLockedMemoryDir(markdownDir: string, filePath: string): boolean {
  const lockedDir = path.resolve(markdownDir, LOCKED_MEMORY_DIR);
  const rel = path.relative(lockedDir, path.resolve(filePath));
  return rel.length > 0 && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function isMemoryLocked(markdownDir: string, id: string): boolean {
  return fs.existsSync(path.join(markdownDir, LOCKED_MEMORY_DIR, `${id}.md`));
}

export function assertMemoryNotLocked(markdownDir: string, id: string): void {
  if (isMemoryLocked(markdownDir, id)) {
    throw new SafetyError(`Memory entry "${id}" is locked and cannot be modified.`);
  }
}

export function slugifyId(input: string): string {
  const cleaned = input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return cleaned || 'memory-entry';
}

export function assertValidMemoryId(id: string): string {
  const trimmed = id.trim();
  if (!VALID_ID_RE.test(trimmed)) {
    throw new Error(
      `Invalid memory ID "${id}" (expected lowercase alphanumeric with - or _).`,
    );
  }
  return trimmed;
}

function escapeYamlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

function unquoteYamlString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function serializeMemoryMarkdown(entry: MemoryEntry): string {
  const id = assertValidMemoryId(entry.id);
  const tagsYaml = `[${entry.tags.map((t) => `"${escapeYamlString(t.trim())}"`).join(', ')}]`;
  const status = normalizeMemoryStatus(entry.status);
  const scope = normalizeMemoryScope(entry.scope);
  const reinforceCount =
    typeof entry.reinforceCount === 'number' && Number.isFinite(entry.reinforceCount) && entry.reinforceCount > 0
      ? Math.floor(entry.reinforceCount)
      : 0;
  const supersededBy = entry.supersededBy?.trim();
  const promotedSkill = entry.promotedSkill?.trim();
  const lines = [
    '---',
    `id: "${escapeYamlString(id)}"`,
    `title: "${escapeYamlString(entry.title)}"`,
    `tags: ${tagsYaml}`,
    `importance: ${entry.importance}`,
    `verified: ${entry.verified ? 'true' : 'false'}`,
    `status: "${status}"`,
    ...(scope !== DEFAULT_MEMORY_SCOPE ? [`scope: "${escapeYamlString(scope)}"`] : []),
    ...(reinforceCount > 0 ? [`reinforceCount: ${reinforceCount}`] : []),
    ...(supersededBy ? [`supersededBy: "${escapeYamlString(supersededBy)}"`] : []),
    ...(promotedSkill ? [`promotedSkill: "${escapeYamlString(promotedSkill)}"`] : []),
    `source: "${escapeYamlString(entry.source)}"`,
    `createdAt: "${escapeYamlString(entry.createdAt)}"`,
    `updatedAt: "${escapeYamlString(entry.updatedAt)}"`,
    '---',
    '',
    entry.content.trim(),
    '',
  ];
  return lines.join('\n');
}

function parseTagsValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner
      .split(',')
      .map((part) => unquoteYamlString(part))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return trimmed
    .split(',')
    .map((part) => unquoteYamlString(part))
    .map((s) => s.trim())
    .filter(Boolean);
}

export function parseMemoryMarkdown(raw: string, fallbackId?: string): MemoryEntry {
  const normalized = raw.replace(/\r\n/g, '\n');
  let meta: Record<string, string> = {};
  let body = normalized.trim();

  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---\n', 4);
    if (endIdx !== -1) {
      const frontmatterBlock = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 5).trim();
      for (const line of frontmatterBlock.split('\n')) {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) continue;
        const key = line.slice(0, colonIdx).trim();
        const val = line.slice(colonIdx + 1).trim();
        if (key) {
          meta[key] = val;
        }
      }
    }
  }

  const rawId = meta.id ? unquoteYamlString(meta.id) : fallbackId ?? slugifyId(body.slice(0, 32));
  const id = assertValidMemoryId(slugifyId(rawId));
  const title = meta.title ? unquoteYamlString(meta.title) : id;
  const tags = meta.tags ? parseTagsValue(meta.tags) : [];
  const parsedImp = meta.importance !== undefined ? Number(meta.importance) : 0.5;
  const importance = Number.isFinite(parsedImp) ? Math.max(0, Math.min(1, parsedImp)) : 0.5;
  const verified = meta.verified ? meta.verified.trim().toLowerCase() === 'true' : false;
  const status = normalizeMemoryStatus(meta.status ? unquoteYamlString(meta.status) : undefined);
  const rawScope = meta.scope ? unquoteYamlString(meta.scope) : undefined;
  let scope = DEFAULT_MEMORY_SCOPE;
  if (rawScope) {
    try {
      scope = normalizeMemoryScope(rawScope);
    } catch {
      scope = DEFAULT_MEMORY_SCOPE;
    }
  }
  const rawReinforce = meta.reinforceCount ?? meta.reinforce_count;
  const parsedReinforce = rawReinforce !== undefined ? Number(rawReinforce) : 0;
  const reinforceCount =
    Number.isFinite(parsedReinforce) && parsedReinforce > 0 ? Math.floor(parsedReinforce) : 0;
  const rawSupersededBy = meta.supersededBy ?? meta.superseded_by;
  const supersededBy = rawSupersededBy ? unquoteYamlString(rawSupersededBy).trim() : '';
  const rawPromotedSkill = meta.promotedSkill ?? meta.promoted_skill;
  const promotedSkill = rawPromotedSkill ? unquoteYamlString(rawPromotedSkill).trim() : '';
  const source = meta.source ? unquoteYamlString(meta.source) : 'markdown';
  const nowIso = new Date().toISOString();
  const createdAt = meta.createdAt ? unquoteYamlString(meta.createdAt) : nowIso;
  const updatedAt = meta.updatedAt ? unquoteYamlString(meta.updatedAt) : createdAt;

  return {
    id,
    title,
    tags,
    importance,
    verified,
    status,
    scope,
    reinforceCount,
    ...(supersededBy ? { supersededBy } : {}),
    ...(promotedSkill ? { promotedSkill } : {}),
    source,
    createdAt,
    updatedAt,
    content: body,
  };
}

/**
 * Atomically writes a canonical Markdown memory file guarded by root containment,
 * sensitive-path blocking, and secret scanning.
 */
export function writeMemoryMarkdownAtomic(markdownDir: string, entry: MemoryEntry): string {
  const safeId = assertValidMemoryId(entry.id);
  const filePath = assertPathWithinRoot(markdownDir, `${safeId}.md`);
  assertNotSensitiveWrite([filePath]);
  assertMemoryNotLocked(markdownDir, safeId);

  const serialized = serializeMemoryMarkdown(entry);
  assertNoSecretLeak(serialized, `memory:${safeId}`);

  fs.mkdirSync(markdownDir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return filePath;
}
