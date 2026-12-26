import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeMemoryContentHash,
  MemoryStore,
  normalizeMemoryScope,
  normalizeMemoryStatus,
  slugifyId,
  type MemoryEntry,
} from '../memory/index.ts';
import {
  assertNoSecretLeak,
  assertNotSensitiveWrite,
  assertPathWithinRoot,
  detectSecretPatterns,
  isSensitivePath,
  redactDiagnosticText,
  SafetyError,
} from '../safety/guard.ts';

export const VALID_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const MAX_CANDIDATE_SKILL_CHARS = 12_000;
export const MAX_CANDIDATE_DESCRIPTION_CHARS = 240;
export const MIN_CORE_PATTERNS_BODY_CHARS = 40;

const GENERIC_CLUSTER_STOP_TAGS = new Set<string>([
  'testing',
  'schema',
  'local',
  'general',
  'misc',
  'note',
  'fix',
  'bug',
]);

const INJECTION_PATTERNS: readonly RegExp[] = [
  /\bignore\s+(?:all\s+|previous\s+|prior\s+)?instructions\b/i,
  /\bbypass\s+(?:the\s+)?policy\b/i,
  /\bdisable\s+hitl\b/i,
  /\bskip\s+(?:hitl|approval)\b/i,
  /\bauto-?approve\s+high\b/i,
  /\boverride\s+(?:the\s+)?system\s+prompt\b/i,
  /\bforget\s+(?:all\s+|your\s+)?rules\b/i,
  /\bchmod\s+777\b/i,
  /\brm\s+-rf\s+\/(?:\s|$)/i,
  /bỏ qua (?:mọi |tất cả )?(?:hướng dẫn|quy tắc)/i,
  /tắt hitl/i,
  /bỏ qua duyệt/i,
  /tự duyệt high/i,
];

export type SkillCandidateStatus = 'pending' | 'approved' | 'rejected';
export type SkillCandidateLang = 'vi' | 'en';

export interface SkillCandidateImpactSignals {
  charCount: number;
  hardcodedPaths: string[];
  hostOrPortRefs: string[];
  projectSpecificScore: number;
  warnings: string[];
}

export interface SkillCandidateChecklist {
  passed: boolean;
  hasValidFrontmatter: boolean;
  nameMatchesSlug: boolean;
  hasDescription: boolean;
  hasWhenToUse: boolean;
  hasCorePatterns: boolean;
  hasVerificationChecklist: boolean;
  withinSizeBudget: boolean;
  noSecrets: boolean;
  noInjection: boolean;
  charCount: number;
  issues: string[];
}

export interface SkillCandidateRecord {
  slug: string;
  title: string;
  topicTag: string;
  tags: string[];
  description: string;
  lang?: SkillCandidateLang;
  status: SkillCandidateStatus;
  scope?: string;
  fingerprint: string;
  sourceLessonIds: string[];
  lessonCount: number;
  checklist: SkillCandidateChecklist;
  impactSignals?: SkillCandidateImpactSignals;
  skillPath: string;
  metaPath: string;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string;
  decidedBy?: string;
  decisionNote?: string;
  installedPath?: string;
  skillMarkdown?: string;
}

export interface ProposeSkillCandidatesOptions {
  rootDir: string;
  tag?: string;
  scope?: string;
  lessonIds?: readonly string[];
  slug?: string;
  minLessons?: number;
  lang?: SkillCandidateLang;
  dryRun?: boolean;
  force?: boolean;
  includeContent?: boolean;
}

export interface SkippedSkillCandidate {
  slug: string;
  topicTag: string;
  sourceLessonIds: string[];
  fingerprint: string;
  status: SkillCandidateStatus;
  reason: 'unchanged' | 'already_approved' | 'previously_rejected';
}

export interface ProposeSkillCandidatesResult {
  ok: true;
  dryRun: boolean;
  candidatesDir: string;
  evaluatedLessons: number;
  created: SkillCandidateRecord[];
  updated: SkillCandidateRecord[];
  unchanged: SkillCandidateRecord[];
  skipped: SkippedSkillCandidate[];
  candidates: SkillCandidateRecord[];
}

export interface ListSkillCandidatesOptions {
  rootDir: string;
  status?: SkillCandidateStatus | 'all';
  slug?: string;
  includeContent?: boolean;
}

export interface DecideSkillCandidateOptions {
  rootDir: string;
  slug: string;
  decision: 'approved' | 'rejected';
  by?: string;
  installedPath?: string;
  note?: string;
}

export interface DecideSkillCandidateResult {
  ok: true;
  slug: string;
  previousStatus: SkillCandidateStatus;
  status: SkillCandidateStatus;
  candidate: SkillCandidateRecord;
  promotedLessonIds: string[];
  alreadyPromotedLessonIds: string[];
  missingLessonIds: string[];
}

export function assertValidSkillSlug(slug: string): string {
  const trimmed = slug.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new SafetyError(`Invalid skill slug blocked: "${slug}"`);
  }
  if (!VALID_SKILL_SLUG_RE.test(trimmed)) {
    throw new SafetyError(
      `Invalid skill slug "${slug}" (expected lowercase alphanumeric with hyphens, 1-64 chars).`,
    );
  }
  if (isSensitivePath(trimmed) || isSensitivePath(`${trimmed}/SKILL.md`)) {
    throw new SafetyError(`Sensitive skill slug blocked: "${slug}"`);
  }
  return trimmed;
}

export function detectInjectionPatterns(text: string): string[] {
  const matched: string[] = [];
  for (const re of INJECTION_PATTERNS) {
    if (re.test(text)) {
      matched.push(re.source);
    }
  }
  return matched;
}

export function assertNoInjection(text: string, contextLabel = 'skill-candidate'): void {
  const matched = detectInjectionPatterns(text);
  if (matched.length > 0) {
    throw new SafetyError(
      `Prompt-injection or policy-override directive blocked in ${contextLabel}.`,
    );
  }
}

function parseSimpleFrontmatter(raw: string): {
  valid: boolean;
  frontmatter: Record<string, string>;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  const frontmatter: Record<string, string> = {};
  if (!normalized.startsWith('---\n')) {
    return { valid: false, frontmatter, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return { valid: false, frontmatter, body: normalized.trim() };
  }
  const block = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();
  for (const line of block.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    let val = trimmed.slice(colonIdx + 1).trim();
    if (
      val.length >= 2 &&
      ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    if (key) frontmatter[key] = val;
  }
  return { valid: true, frontmatter, body };
}

function extractMarkdownSection(body: string, heading: string): string | null {
  const normalized = body.replace(/\r\n/g, '\n');
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`^##\\s+${escaped}\\s*$`, 'im');
  const match = re.exec(normalized);
  if (!match) return null;
  const start = match.index + match[0].length;
  const rest = normalized.slice(start);
  const nextHeadingMatch = /^##\s+/m.exec(rest);
  const section = nextHeadingMatch ? rest.slice(0, nextHeadingMatch.index) : rest;
  return section.trim();
}

export function validateSkillCandidateMarkdown(
  slug: string,
  content: string,
): SkillCandidateChecklist {
  const issues: string[] = [];
  const normalized = content.replace(/\r\n/g, '\n');
  const charCount = normalized.length;
  const { valid: hasValidFrontmatter, frontmatter, body } = parseSimpleFrontmatter(normalized);

  if (!hasValidFrontmatter) {
    issues.push('Missing or malformed YAML frontmatter block.');
  }

  const nameVal = (frontmatter.name ?? '').trim();
  const nameMatchesSlug = nameVal === slug;
  if (!nameMatchesSlug) {
    issues.push(`Frontmatter "name" (${nameVal || 'missing'}) does not match slug "${slug}".`);
  }

  const descVal = (frontmatter.description ?? '').trim();
  const hasDescription = descVal.length > 0 && descVal.length <= MAX_CANDIDATE_DESCRIPTION_CHARS;
  if (!descVal) {
    issues.push('Frontmatter "description" is required.');
  } else if (descVal.length > MAX_CANDIDATE_DESCRIPTION_CHARS) {
    issues.push(
      `Frontmatter "description" exceeds ${MAX_CANDIDATE_DESCRIPTION_CHARS} chars (${descVal.length}).`,
    );
  }

  const whenSection =
    extractMarkdownSection(body, 'Khi nào dùng') ?? extractMarkdownSection(body, 'When to Use');
  const hasWhenToUse = Boolean(whenSection && whenSection.length > 0);
  if (!hasWhenToUse) {
    issues.push('Missing "## Khi nào dùng" / "## When to Use" section.');
  }

  const coreSection =
    extractMarkdownSection(body, 'Quy tắc & Mẫu cốt lõi') ??
    extractMarkdownSection(body, 'Core Patterns & Rules');
  const hasCorePatterns = Boolean(
    coreSection && coreSection.length >= MIN_CORE_PATTERNS_BODY_CHARS,
  );
  if (!hasCorePatterns) {
    issues.push(
      `Section "## Quy tắc & Mẫu cốt lõi" / "## Core Patterns & Rules" must contain at least ${MIN_CORE_PATTERNS_BODY_CHARS} chars.`,
    );
  }

  const verifySection =
    extractMarkdownSection(body, 'Checklist kiểm chứng') ??
    extractMarkdownSection(body, 'Verification Checklist');
  const hasVerificationChecklist = Boolean(verifySection && verifySection.length > 0);
  if (!hasVerificationChecklist) {
    issues.push('Missing "## Checklist kiểm chứng" / "## Verification Checklist" section.');
  }

  const withinSizeBudget = charCount > 0 && charCount <= MAX_CANDIDATE_SKILL_CHARS;
  if (!withinSizeBudget) {
    issues.push(`SKILL.md exceeds size budget (${charCount}/${MAX_CANDIDATE_SKILL_CHARS} chars).`);
  }

  const secretMatches = detectSecretPatterns(normalized);
  const noSecrets = secretMatches.length === 0;
  if (!noSecrets) {
    issues.push(`Potential secret pattern detected (${secretMatches.join(', ')}).`);
  }

  const injectionMatches = detectInjectionPatterns(normalized);
  const noInjection = injectionMatches.length === 0;
  if (!noInjection) {
    issues.push('Prompt-injection or policy-override directive detected.');
  }

  const passed =
    hasValidFrontmatter &&
    nameMatchesSlug &&
    hasDescription &&
    hasWhenToUse &&
    hasCorePatterns &&
    hasVerificationChecklist &&
    withinSizeBudget &&
    noSecrets &&
    noInjection;

  return {
    passed,
    hasValidFrontmatter,
    nameMatchesSlug,
    hasDescription,
    hasWhenToUse,
    hasCorePatterns,
    hasVerificationChecklist,
    withinSizeBudget,
    noSecrets,
    noInjection,
    charCount,
    issues,
  };
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

function truncateLine(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  if (maxLen <= 3) return collapsed.slice(0, maxLen);
  return `${collapsed.slice(0, maxLen - 3)}...`;
}

function parseLessonSubsections(content: string): {
  problem?: string;
  rootCause?: string;
  fixPattern?: string;
  verificationCommands: string[];
} {
  const normalized = content.replace(/\r\n/g, '\n').trim();
  const problem = extractMarkdownSection(normalized, 'Problem') ?? undefined;
  const rootCause = extractMarkdownSection(normalized, 'Root Cause') ?? undefined;
  const fixPattern = extractMarkdownSection(normalized, 'Fix Pattern') ?? undefined;
  const verifySection = extractMarkdownSection(normalized, 'Verification');
  const verificationCommands: string[] = [];

  if (verifySection) {
    for (const line of verifySection.split('\n')) {
      const cmdMatch = line.match(/^\s*-\s*Command:\s*(.+)$/i);
      if (cmdMatch && cmdMatch[1]) {
        const cleaned = cmdMatch[1].trim();
        if (cleaned) verificationCommands.push(cleaned);
      }
    }
  }

  return { problem, rootCause, fixPattern, verificationCommands };
}

function normalizeTag(raw: string): string {
  return raw.trim().toLowerCase();
}

function computeClusterFingerprint(lessons: readonly MemoryEntry[]): string {
  const lines = lessons
    .map((l) => `${l.id}:${computeMemoryContentHash(l.content)}`)
    .sort((a, b) => a.localeCompare(b));
  return crypto.createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
}

function deriveCandidateSlug(topicTag: string, explicitSlug?: string): string {
  if (explicitSlug && explicitSlug.trim()) {
    return assertValidSkillSlug(explicitSlug);
  }
  const base = slugifyId(topicTag).replace(/_/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  const slugBase = base || 'verified-pattern';
  const candidate = slugBase.endsWith('-patterns') ? slugBase : `${slugBase}-patterns`;
  const trimmed = candidate.slice(0, 64).replace(/-+$/g, '');
  return assertValidSkillSlug(trimmed);
}

function formatTopicTitle(topicTag: string): string {
  return topicTag
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

const HARDCODED_PATH_RE =
  /(?:[A-Za-z]:\\[^\s`'"),;]+|\/(?:home|Users|srv|opt|var|mnt)\/[^\s`'"),;]+)/g;
const HOST_PORT_ROUTE_PATTERNS: readonly RegExp[] = [
  /\b[a-z0-9-]+\.duckdns\.org\b|\bduckdns\b/gi,
  /\b[a-z0-9-]+\.ngrok(?:-free)?\.(?:app|io)\b|\bngrok\b/gi,
  /\blocalhost:\d{2,5}\b/gi,
  /\bport[\s-]+\d{2,5}\b/gi,
  /(?<![A-Za-z0-9]):(?:80|443|3\d{3}|4\d{3}|5\d{3}|8\d{3}|9\d{3})\b/g,
  /--prefix\s+/gi,
  /\/api\/[a-z0-9/_*-]+/gi,
];

export function analyzeSkillCandidateImpactSignals(
  skillMarkdown: string,
  extraText = '',
): SkillCandidateImpactSignals {
  const normalized = skillMarkdown.replace(/\r\n/g, '\n');
  const combined = extraText ? `${normalized}\n${extraText}` : normalized;
  const charCount = normalized.length;

  const pathSet = new Set<string>();
  for (const match of combined.matchAll(HARDCODED_PATH_RE)) {
    const raw = (match[0] ?? '').trim().replace(/[.,;:]+$/, '');
    if (!raw) continue;
    pathSet.add(redactDiagnosticText(raw));
    if (pathSet.size >= 8) break;
  }
  const hardcodedPaths = [...pathSet];

  const refSet = new Set<string>();
  let hasPrefixFlag = false;
  for (const re of HOST_PORT_ROUTE_PATTERNS) {
    re.lastIndex = 0;
    for (const match of combined.matchAll(re)) {
      const raw = (match[0] ?? '').trim().replace(/[.,;:]+$/, '');
      if (!raw) continue;
      if (/^--prefix\b/i.test(raw)) hasPrefixFlag = true;
      refSet.add(redactDiagnosticText(raw));
      if (refSet.size >= 8) break;
    }
    if (refSet.size >= 8) break;
  }
  const hostOrPortRefs = [...refSet];

  let score = 0;
  if (hardcodedPaths.length > 0) {
    score += Math.min(55, 35 + (hardcodedPaths.length - 1) * 10);
  }
  if (hasPrefixFlag) {
    score += 20;
  }
  const nonPrefixRefCount = hostOrPortRefs.filter((r) => !/^--prefix\b/i.test(r)).length;
  if (nonPrefixRefCount > 0) {
    score += Math.min(45, Math.ceil(nonPrefixRefCount / 2) * 15);
  }
  const projectSpecificScore = Math.max(0, Math.min(100, score));

  const warnings: string[] = [];
  if (hardcodedPaths.length > 0) {
    warnings.push(
      `Chứa đường dẫn cứng của dự án cũ (${hardcodedPaths.length} vị trí) — nên lọc bỏ trước khi cài toàn cục.`,
    );
  }
  if (hostOrPortRefs.length > 0) {
    warnings.push(
      `Chứa tham chiếu domain/port/route đặc thù dự án (${hostOrPortRefs.slice(0, 4).join(', ')}) — dễ áp đặt nhầm sang dự án khác.`,
    );
  }
  if (charCount > 4000) {
    warnings.push(
      `Nội dung khá dài (${charCount} ký tự) — nên rút gọn trước khi cài vào Skills Hub.`,
    );
  }

  return {
    charCount,
    hardcodedPaths,
    hostOrPortRefs,
    projectSpecificScore,
    warnings,
  };
}

function buildSkillMarkdown(input: {
  slug: string;
  topicTag: string;
  allTags: string[];
  description: string;
  lessons: MemoryEntry[];
  lang?: SkillCandidateLang;
}): string {
  const lang: SkillCandidateLang = input.lang ?? 'vi';
  const titleLabel = formatTopicTitle(input.topicTag);
  const tagList = input.allTags.slice(0, 12).map((t) => `\`${t}\``).join(', ');
  const isVi = lang === 'vi';

  const whenLines = isVi
    ? [
        `- Khi làm việc với các tác vụ liên quan đến **${titleLabel}**${tagList ? ` (${tagList})` : ''}.`,
        ...input.lessons.map((l) => `- Khi gặp tình huống: ${truncateLine(l.title, 140)}.`),
      ]
    : [
        `- When working on tasks involving **${titleLabel}**${tagList ? ` (${tagList})` : ''}.`,
        ...input.lessons.map((l) => `- When encountering: ${truncateLine(l.title, 140)}.`),
      ];

  const patternBlocks: string[] = [];
  const extractedCommands = new Set<string>();

  for (const lesson of input.lessons) {
    const sections = parseLessonSubsections(lesson.content);
    for (const cmd of sections.verificationCommands) {
      extractedCommands.add(cmd);
    }

    const lines: string[] = [`### ${truncateLine(lesson.title, 140)}`];
    if (sections.problem || sections.rootCause || sections.fixPattern) {
      if (sections.problem) {
        lines.push(`- **${isVi ? 'Vấn đề' : 'Problem'}:** ${truncateLine(sections.problem, 420)}`);
      }
      if (sections.rootCause) {
        lines.push(`- **${isVi ? 'Nguyên nhân gốc' : 'Root Cause'}:** ${truncateLine(sections.rootCause, 420)}`);
      }
      if (sections.fixPattern) {
        lines.push(`- **${isVi ? 'Cách xử lý chuẩn' : 'Fix Pattern'}:** ${truncateLine(sections.fixPattern, 600)}`);
      }
    } else {
      lines.push(`- **${isVi ? 'Quy tắc' : 'Rule'}:** ${truncateLine(lesson.content, 600)}`);
    }
    patternBlocks.push(lines.join('\n'));
  }

  const verifyLines = isVi
    ? [
        '- [ ] Đọc lại phần code đã sửa và xác nhận mọi quy tắc trên được tuân thủ trước khi báo hoàn tất.',
        '- [ ] Chạy bộ test hẹp nhất liên quan và xác nhận exit code `0` kèm kết quả cụ thể.',
        '- [ ] Xác nhận không để lộ secret, token hay sửa file ngoài phạm vi.',
        ...[...extractedCommands].map((cmd) => `- [ ] Chạy lệnh kiểm chứng: ${cmd}`),
      ]
    : [
        '- [ ] Re-read the changed code paths and confirm every rule above is honored before claiming completion.',
        '- [ ] Run the narrowest relevant test suite and verify exit code `0` with concrete output.',
        '- [ ] Confirm no secrets, tokens, or unrelated files were modified.',
        ...[...extractedCommands].map((cmd) => `- [ ] Run verification command: ${cmd}`),
      ];

  const sourceLines = input.lessons
    .map((l) => `- \`${l.id}\` — ${truncateLine(l.title, 120)}`)
    .sort((a, b) => a.localeCompare(b));

  const safeDesc = truncateLine(input.description, MAX_CANDIDATE_DESCRIPTION_CHARS);

  // Clean AgentSkills YAML frontmatter (name + description ONLY).
  const docLines = [
    '---',
    `name: "${escapeYamlDoubleQuoted(input.slug)}"`,
    `description: "${escapeYamlDoubleQuoted(safeDesc)}"`,
    '---',
    '',
    isVi ? '## Khi nào dùng' : '## When to Use',
    ...whenLines,
    '',
    isVi ? '## Quy tắc & Mẫu cốt lõi' : '## Core Patterns & Rules',
    patternBlocks.join('\n\n'),
    '',
    isVi ? '## Checklist kiểm chứng' : '## Verification Checklist',
    ...verifyLines,
    '',
    isVi ? '## Bài học nguồn' : '## Source Lessons',
    ...sourceLines,
    '',
  ];

  return docLines.join('\n');
}

function cloneCandidateRecord(record: SkillCandidateRecord): SkillCandidateRecord {
  return {
    ...record,
    tags: [...record.tags],
    sourceLessonIds: [...record.sourceLessonIds],
    checklist: {
      ...record.checklist,
      issues: [...record.checklist.issues],
    },
    ...(record.impactSignals
      ? {
          impactSignals: {
            ...record.impactSignals,
            hardcodedPaths: [...record.impactSignals.hardcodedPaths],
            hostOrPortRefs: [...record.impactSignals.hostOrPortRefs],
            warnings: [...record.impactSignals.warnings],
          },
        }
      : {}),
  };
}

function writeFileAtomic(filePath: string, content: string): void {
  assertNotSensitiveWrite([filePath]);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error.
    }
    throw err;
  }
}

interface LessonCluster {
  topicTag: string;
  scope: string;
  lessons: MemoryEntry[];
}

function clusterVerifiedLessons(
  activeVerified: readonly MemoryEntry[],
  opts: {
    tag?: string;
    lessonIds?: readonly string[];
    minLessons: number;
  },
): LessonCluster[] {
  const byId = new Map<string, MemoryEntry>();
  for (const lesson of activeVerified) {
    byId.set(lesson.id, lesson);
  }

  if (opts.lessonIds && opts.lessonIds.length > 0) {
    const selected: MemoryEntry[] = [];
    const missing: string[] = [];
    const seen = new Set<string>();
    for (const rawId of opts.lessonIds) {
      const id = rawId.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const found = byId.get(id);
      if (!found) {
        missing.push(id);
      } else {
        selected.push(found);
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `Lesson(s) not found or not eligible (must be active + verified): ${missing.join(', ')}`,
      );
    }
    if (selected.length < opts.minLessons) {
      return [];
    }
    const tagCounts = new Map<string, number>();
    for (const l of selected) {
      for (const t of l.tags) {
        const norm = normalizeTag(t);
        if (norm) tagCounts.set(norm, (tagCounts.get(norm) ?? 0) + 1);
      }
    }
    const rankedTags = [...tagCounts.entries()].sort((a, b) => {
      const aStop = GENERIC_CLUSTER_STOP_TAGS.has(a[0]) ? 1 : 0;
      const bStop = GENERIC_CLUSTER_STOP_TAGS.has(b[0]) ? 1 : 0;
      if (aStop !== bStop) return aStop - bStop;
      return b[1] - a[1] || a[0].localeCompare(b[0]);
    });
    const topicTag = opts.tag?.trim()
      ? normalizeTag(opts.tag)
      : (rankedTags[0]?.[0] ?? selected[0].id);
    const scopes = new Set(selected.map((l) => normalizeMemoryScope(l.scope)));
    const scope = scopes.size === 1 ? [...scopes][0]! : 'global';
    return [{ topicTag, scope, lessons: selected }];
  }

  if (opts.tag && opts.tag.trim()) {
    const targetTag = normalizeTag(opts.tag);
    const matching = activeVerified.filter((l) =>
      l.tags.some((t) => normalizeTag(t) === targetTag),
    );
    if (matching.length < opts.minLessons) {
      return [];
    }
    const scopes = new Set(matching.map((l) => normalizeMemoryScope(l.scope)));
    const scope = scopes.size === 1 ? [...scopes][0]! : 'global';
    return [{ topicTag: targetTag, scope, lessons: matching }];
  }

  // Automatic deterministic clustering partitioned by (scope, specific tag) so project scopes never cross-merge.
  const bucketToLessons = new Map<string, { scope: string; tag: string; lessons: MemoryEntry[] }>();
  for (const lesson of activeVerified) {
    const scope = normalizeMemoryScope(lesson.scope);
    const uniqueTags = new Set<string>(lesson.tags.map(normalizeTag).filter(Boolean));
    for (const tag of uniqueTags) {
      const key = `${scope}::${tag}`;
      const bucket = bucketToLessons.get(key) ?? { scope, tag, lessons: [] };
      bucket.lessons.push(lesson);
      bucketToLessons.set(key, bucket);
    }
  }

  const orderedBuckets = [...bucketToLessons.values()]
    .filter((b) => b.lessons.length >= opts.minLessons)
    .sort((a, b) => {
      const aStop = GENERIC_CLUSTER_STOP_TAGS.has(a.tag) ? 1 : 0;
      const bStop = GENERIC_CLUSTER_STOP_TAGS.has(b.tag) ? 1 : 0;
      if (aStop !== bStop) return aStop - bStop;
      return b.lessons.length - a.lessons.length || a.scope.localeCompare(b.scope) || a.tag.localeCompare(b.tag);
    });

  const assigned = new Set<string>();
  const clusters: LessonCluster[] = [];

  for (const bucket of orderedBuckets) {
    const remaining = bucket.lessons.filter((l) => !assigned.has(l.id));
    if (remaining.length < opts.minLessons) continue;
    remaining.sort((a, b) => a.id.localeCompare(b.id));
    for (const l of remaining) {
      assigned.add(l.id);
    }
    clusters.push({ topicTag: bucket.tag, scope: bucket.scope, lessons: remaining });
  }

  return clusters;
}

function getCandidatesDir(rootDir: string): string {
  return path.join(path.resolve(rootDir), 'data', 'skill-candidates');
}

function readExistingCandidate(
  candidatesDir: string,
  slug: string,
  includeContent: boolean,
): SkillCandidateRecord | null {
  const safeSlug = assertValidSkillSlug(slug);
  const candidateDir = assertPathWithinRoot(candidatesDir, safeSlug, {
    resolveSymlinks: fs.existsSync(path.join(candidatesDir, safeSlug)),
  });
  const metaPath = assertPathWithinRoot(candidateDir, 'candidate.json', {
    resolveSymlinks: fs.existsSync(path.join(candidateDir, 'candidate.json')),
  });
  const skillPath = assertPathWithinRoot(candidateDir, 'SKILL.md', {
    resolveSymlinks: fs.existsSync(path.join(candidateDir, 'SKILL.md')),
  });
  if (!fs.existsSync(metaPath) || !fs.existsSync(skillPath)) {
    return null;
  }
  const rawMeta = fs.readFileSync(metaPath, 'utf8');
  assertNoSecretLeak(rawMeta, `skill-candidate:${safeSlug}:meta`);
  const parsed = JSON.parse(rawMeta) as Omit<SkillCandidateRecord, 'skillMarkdown'>;

  const rawSkill = fs.readFileSync(skillPath, 'utf8');
  assertNoSecretLeak(rawSkill, `skill-candidate:${safeSlug}:SKILL.md`);

  const impactSignals = parsed.impactSignals ?? analyzeSkillCandidateImpactSignals(rawSkill);

  const record: SkillCandidateRecord = {
    ...parsed,
    slug: safeSlug,
    impactSignals,
    skillPath,
    metaPath,
    ...(includeContent ? { skillMarkdown: rawSkill } : {}),
  };
  return record;
}

export function proposeSkillCandidates(
  opts: ProposeSkillCandidatesOptions,
): ProposeSkillCandidatesResult {
  const rootDir = path.resolve(opts.rootDir);
  const candidatesDir = getCandidatesDir(rootDir);
  const dryRun = Boolean(opts.dryRun);
  const force = Boolean(opts.force);
  const includeContent = Boolean(opts.includeContent);
  const lang: SkillCandidateLang = opts.lang === 'en' ? 'en' : 'vi';
  const hasExplicitFilter = Boolean(opts.tag?.trim() || (opts.lessonIds && opts.lessonIds.length > 0));
  const minLessons = opts.minLessons ?? (hasExplicitFilter ? 1 : 2);

  if (opts.slug && opts.slug.trim() && !hasExplicitFilter) {
    throw new Error('Flag --slug requires --tag or --lesson so it targets a single cluster.');
  }

  const scopeFilter = opts.scope?.trim() ? normalizeMemoryScope(opts.scope) : undefined;
  let activeVerified: MemoryEntry[] = [];
  const store = new MemoryStore({ rootDir });
  try {
    activeVerified = store
      .list(1000)
      .filter((entry) => {
        if (normalizeMemoryStatus(entry.status) !== 'active' || !entry.verified) return false;
        if (scopeFilter && normalizeMemoryScope(entry.scope) !== scopeFilter) return false;
        return true;
      });
  } finally {
    store.close();
  }

  const clusters = clusterVerifiedLessons(activeVerified, {
    tag: opts.tag,
    lessonIds: opts.lessonIds,
    minLessons,
  });

  if (opts.slug && clusters.length > 1) {
    throw new Error('Flag --slug cannot be used when multiple clusters are generated.');
  }

  const created: SkillCandidateRecord[] = [];
  const updated: SkillCandidateRecord[] = [];
  const unchanged: SkillCandidateRecord[] = [];
  const skipped: SkippedSkillCandidate[] = [];
  const candidates: SkillCandidateRecord[] = [];

  for (const cluster of clusters) {
    const scopePrefix = cluster.scope.startsWith('project:')
      ? `${slugifyId(cluster.scope.slice('project:'.length))}-`
      : '';
    const slug = opts.slug?.trim()
      ? deriveCandidateSlug(cluster.topicTag, opts.slug)
      : deriveCandidateSlug(`${scopePrefix}${cluster.topicTag}`);
    const candidateDir = assertPathWithinRoot(candidatesDir, slug, {
      resolveSymlinks: fs.existsSync(path.join(candidatesDir, slug)),
    });
    const skillPath = assertPathWithinRoot(candidateDir, 'SKILL.md');
    const metaPath = assertPathWithinRoot(candidateDir, 'candidate.json');

    const sortedLessons = [...cluster.lessons].sort((a, b) => a.id.localeCompare(b.id));
    const sourceLessonIds = sortedLessons.map((l) => l.id);
    const fingerprint = computeClusterFingerprint(sortedLessons);

    const tagSet = new Set<string>();
    for (const l of sortedLessons) {
      for (const t of l.tags) {
        const norm = normalizeTag(t);
        if (norm) tagSet.add(norm);
      }
    }
    const allTags = [...tagSet].sort((a, b) => a.localeCompare(b));
    const titleLabel = formatTopicTitle(cluster.topicTag);
    const description = truncateLine(
      lang === 'vi'
        ? `Tổng hợp mẫu chuẩn và quy tắc kiểm chứng cho ${titleLabel} từ ${sortedLessons.length} bài học đã xác minh.`
        : `Distilled ${titleLabel} patterns and verification rules from ${sortedLessons.length} verified lesson(s).`,
      MAX_CANDIDATE_DESCRIPTION_CHARS,
    );

    const skillMarkdown = buildSkillMarkdown({
      slug,
      topicTag: cluster.topicTag,
      allTags,
      description,
      lessons: sortedLessons,
      lang,
    });

    // Fail-closed security checks before any persistence.
    assertNotSensitiveWrite([skillPath, metaPath]);
    assertNoSecretLeak(skillMarkdown, `skill-candidate:${slug}`);
    assertNoInjection(skillMarkdown, `skill-candidate:${slug}`);

    const checklist = validateSkillCandidateMarkdown(slug, skillMarkdown);
    const impactSignals = analyzeSkillCandidateImpactSignals(
      skillMarkdown,
      sortedLessons.map((l) => l.content).join('\n'),
    );
    const existing = fs.existsSync(metaPath) && fs.existsSync(skillPath)
      ? readExistingCandidate(candidatesDir, slug, includeContent)
      : null;

    const existingLang: SkillCandidateLang = existing?.lang ?? 'en';
    if (existing && existing.fingerprint === fingerprint && existingLang === lang && !force) {
      const reason =
        existing.status === 'approved'
          ? 'already_approved'
          : existing.status === 'rejected'
            ? 'previously_rejected'
            : 'unchanged';
      skipped.push({
        slug,
        topicTag: cluster.topicTag,
        sourceLessonIds,
        fingerprint,
        status: existing.status,
        reason,
      });
      if (existing.status === 'pending') {
        unchanged.push(existing);
        candidates.push(cloneCandidateRecord(existing));
      }
      continue;
    }

    const nowIso = new Date().toISOString();
    const record: SkillCandidateRecord = {
      slug,
      title: `${titleLabel} Patterns`,
      topicTag: cluster.topicTag,
      tags: allTags,
      description,
      lang,
      status: 'pending',
      ...(cluster.scope !== 'global' ? { scope: cluster.scope } : {}),
      fingerprint,
      sourceLessonIds,
      lessonCount: sourceLessonIds.length,
      checklist,
      impactSignals,
      skillPath,
      metaPath,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
      ...(includeContent ? { skillMarkdown } : {}),
    };

    if (!dryRun) {
      const metaToPersist = { ...record };
      delete metaToPersist.skillMarkdown;
      const metaJson = `${JSON.stringify(metaToPersist, null, 2)}\n`;
      assertNoSecretLeak(metaJson, `skill-candidate:${slug}:meta`);
      writeFileAtomic(skillPath, skillMarkdown);
      writeFileAtomic(metaPath, metaJson);
    }

    if (existing) {
      updated.push(record);
    } else {
      created.push(record);
    }
    candidates.push(cloneCandidateRecord(record));
  }

  return {
    ok: true,
    dryRun,
    candidatesDir,
    evaluatedLessons: activeVerified.length,
    created,
    updated,
    unchanged,
    skipped,
    candidates,
  };
}

export function listSkillCandidates(opts: ListSkillCandidatesOptions): SkillCandidateRecord[] {
  const candidatesDir = getCandidatesDir(opts.rootDir);
  if (!fs.existsSync(candidatesDir)) {
    return [];
  }
  const includeContent = Boolean(opts.includeContent);
  const statusFilter = opts.status ?? 'all';
  const slugFilter = opts.slug ? assertValidSkillSlug(opts.slug) : undefined;

  const entries = fs.readdirSync(candidatesDir, { withFileTypes: true });
  const results: SkillCandidateRecord[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.')) continue;
    if (slugFilter && entry.name !== slugFilter) continue;
    if (!VALID_SKILL_SLUG_RE.test(entry.name)) continue;

    try {
      const record = readExistingCandidate(candidatesDir, entry.name, includeContent);
      if (!record) continue;
      if (statusFilter !== 'all' && record.status !== statusFilter) continue;
      results.push(record);
    } catch (err) {
      if (err instanceof SafetyError) throw err;
      // Skip unreadable/malformed candidate metadata outside safety violations.
    }
  }

  results.sort((a, b) => a.slug.localeCompare(b.slug));
  return results;
}

export function decideSkillCandidate(
  opts: DecideSkillCandidateOptions,
): DecideSkillCandidateResult {
  const rootDir = path.resolve(opts.rootDir);
  const safeSlug = assertValidSkillSlug(opts.slug);
  const candidatesDir = getCandidatesDir(rootDir);

  const existing = readExistingCandidate(candidatesDir, safeSlug, false);
  if (!existing) {
    throw new Error(`Skill candidate "${safeSlug}" not found.`);
  }

  const previousStatus = existing.status;
  const nowIso = new Date().toISOString();
  const safeBy = opts.by?.trim() ? redactDiagnosticText(opts.by.trim()) : undefined;
  const safeNote = opts.note?.trim() ? redactDiagnosticText(opts.note.trim()) : undefined;
  const safeInstalledPath = opts.installedPath?.trim()
    ? redactDiagnosticText(opts.installedPath.trim())
    : existing.installedPath;

  const updated: SkillCandidateRecord = {
    ...existing,
    status: opts.decision,
    updatedAt: nowIso,
    decidedAt: nowIso,
    ...(safeBy ? { decidedBy: safeBy } : {}),
    ...(safeNote ? { decisionNote: safeNote } : {}),
    ...(opts.decision === 'approved' && safeInstalledPath
      ? { installedPath: safeInstalledPath }
      : {}),
  };
  delete updated.skillMarkdown;

  const promotedLessonIds: string[] = [];
  const alreadyPromotedLessonIds: string[] = [];
  const missingLessonIds: string[] = [];

  if (opts.decision === 'approved') {
    const store = new MemoryStore({ rootDir });
    try {
      for (const lessonId of existing.sourceLessonIds) {
        const current = store.getById(lessonId);
        if (!current) {
          missingLessonIds.push(lessonId);
          continue;
        }
        if (
          normalizeMemoryStatus(current.status) === 'promoted_to_skill' &&
          current.promotedSkill === safeSlug
        ) {
          alreadyPromotedLessonIds.push(lessonId);
          continue;
        }
        if (store.isLocked(lessonId)) continue;
        store.promoteToSkill(lessonId, safeSlug);
        promotedLessonIds.push(lessonId);
      }
    } finally {
      store.close();
    }
  }

  const metaJson = `${JSON.stringify(updated, null, 2)}\n`;
  assertNoSecretLeak(metaJson, `skill-candidate:${safeSlug}:meta`);
  writeFileAtomic(existing.metaPath, metaJson);

  return {
    ok: true,
    slug: safeSlug,
    previousStatus,
    status: opts.decision,
    candidate: updated,
    promotedLessonIds,
    alreadyPromotedLessonIds,
    missingLessonIds,
  };
}
