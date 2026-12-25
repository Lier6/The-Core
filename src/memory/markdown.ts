import fs from 'node:fs';
import path from 'node:path';
import {
  assertNoSecretLeak,
  assertNotSensitiveWrite,
  assertPathWithinRoot,
} from '../safety/guard.ts';

export const MEMORY_STATUSES = ['active', 'archived', 'superseded', 'promoted_to_skill'] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export interface MemoryEntry {
  id: string;
  title: string;
  tags: string[];
  importance: number;
  verified: boolean;
  status?: MemoryStatus;
  supersededBy?: string;
  promotedSkill?: string;
  source: string;
  createdAt: string;
  updatedAt: string;
  content: string;
}

export function normalizeMemoryStatus(raw?: string): MemoryStatus {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'archived') return 'archived';
  if (normalized === 'superseded') return 'superseded';
  if (normalized === 'promoted_to_skill') return 'promoted_to_skill';
  return 'active';
}

const VALID_ID_RE = /^[a-z0-9][a-z0-9-_]*$/;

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

  const serialized = serializeMemoryMarkdown(entry);
  assertNoSecretLeak(serialized, `memory:${safeId}`);

  fs.mkdirSync(markdownDir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return filePath;
}
