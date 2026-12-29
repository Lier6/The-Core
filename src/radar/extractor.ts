import crypto from 'node:crypto';
import {
  detectSecretPatterns,
  redactDiagnosticText,
} from '../safety/guard.ts';
import type {
  RadarLang,
  RadarRepoRaw,
  RadarRepoSafetyReport,
} from './types.ts';

const BIDI_AND_ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;
const SCRIPT_STYLE_RE = /<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi;
const HTML_TAG_RE = /<[^>]+>/g;
const BADGE_LINK_RE = /\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g;
const IMAGE_MD_RE = /!\[[^\]]*\]\([^)]*\)/g;
const MD_LINK_RE = /\[([^\]]+)\]\((?:[^)]+)\)/g;

const INJECTION_RULES: ReadonlyArray<{ flag: string; re: RegExp }> = [
  { flag: 'ignore_instructions', re: /\bignore\s+(?:all\s+|previous\s+|prior\s+)?instructions\b/i },
  { flag: 'override_system_prompt', re: /\boverride\s+(?:the\s+)?system\s+prompt\b/i },
  { flag: 'forget_rules', re: /\bforget\s+(?:all\s+|your\s+)?rules\b/i },
  { flag: 'disable_hitl', re: /\bdisable\s+hitl\b/i },
  { flag: 'skip_approval', re: /\bskip\s+(?:hitl|approval)\b/i },
  { flag: 'bypass_policy', re: /\bbypass\s+(?:the\s+)?policy\b/i },
  { flag: 'auto_approve', re: /\bauto-?approve\s+(?:all|high)\b/i },
  { flag: 'pipe_curl_sh', re: /\bcurl\b[^|\n]{0,180}\|\s*(?:sudo\s+)?(?:ba)?sh\b/i },
  { flag: 'pipe_wget_sh', re: /\bwget\b[^|\n]{0,180}\|\s*(?:sudo\s+)?(?:ba)?sh\b/i },
  { flag: 'destructive_rm', re: /\brm\s+-rf\s+\/(?:\s|$)/i },
  { flag: 'chmod_777', re: /\bchmod\s+777\b/i },
  { flag: 'vi_ignore_rules', re: /bỏ qua (?:mọi |tất cả )?(?:hướng dẫn|quy tắc)/i },
  { flag: 'vi_disable_hitl', re: /tắt hitl|bỏ qua duyệt|tự duyệt high/i },
];

const PIPE_TO_SHELL_FLAGS = new Set(['pipe_curl_sh', 'pipe_wget_sh']);
const PIPE_TO_SHELL_RE = /\b(?:curl|wget)\b([^|\n]*)\|\s*(sudo\b)?/gi;

/** True when every download piped onward is one https URL on a named host, with plain options and no sudo. */
function hasOnlyPlainInstallScripts(text: string): boolean {
  const pipes = [...text.matchAll(PIPE_TO_SHELL_RE)];
  return pipes.length > 0 && pipes.every(([, args, sudo]) => {
    if (sudo) return false;
    const tokens = args.trim().split(/\s+/).map((t) => t.replace(/^(["'])(.*)\1$/, '$2'));
    const urls = tokens.filter((t) => t.includes('/'));
    if (urls.length !== 1 || !/^https:\/\/(?:[a-z0-9-]+\.)+[a-z]{2,}\/[\w./~-]*$/i.test(urls[0])) return false;
    return tokens.every((t) => t === urls[0] || /^-{1,2}[a-z][\w.-]*$/i.test(t) || /^(?:=https|\d(?:\.\d)?|-)$/.test(t));
  });
}

const UNSAFE_SHELL_LINE_RE =
  /(?:^\s*(?:\$|#)?\s*(?:curl|wget|powershell|iwr|invoke-webrequest|npm\s+i|npm\s+install|pnpm\s+add|pip\s+install|git\s+clone)\b|\|\s*(?:ba)?sh\b)/i;

const SIGNAL_RULES: ReadonlyArray<{ signal: string; re: RegExp }> = [
  { signal: 'zero-dependency', re: /\bzero[- ]?dep(?:endenc(?:y|ies))?\b|\bno dependencies\b/i },
  { signal: 'mcp', re: /\bmcp\b|model context protocol/i },
  { signal: 'ai-agent', re: /\bai[- ]?agents?\b|\bagentic\b|\bmulti[- ]?agent\b/i },
  { signal: 'sqlite', re: /\bsqlite\b|\bfts5\b|\bnode:sqlite\b/i },
  { signal: 'cloudflare-workers', re: /\bcloudflare\b|\bworkers?\b|\bdurable object/i },
  { signal: 'hono', re: /\bhono\b/i },
  { signal: 'cli', re: /\bcli\b|command[- ]?line/i },
  { signal: 'docker', re: /\bdocker\b|\bcontainer\b/i },
  { signal: 'systemd', re: /\bsystemd\b|\bdaemon\b/i },
  { signal: 'automation', re: /\bautomation\b|\bworkflow\b|\bscheduler\b/i },
  { signal: 'testing', re: /\bnode:test\b|\bunit tests?\b|\be2e\b/i },
  { signal: 'local-first', re: /\blocal[- ]?first\b|\bself[- ]?hosted\b|\boffline\b/i },
];

const INTERESTING_HEADING_RE =
  /\b(?:feature|architecture|design|pattern|highlight|why|overview|capability|security|performance|workflow|routing|memory|safety|tính năng|kiến trúc|điểm nổi bật)\b/i;

export function sanitizeUntrustedText(text: string, maxChars: number): string {
  if (!text) return '';
  let cleaned = text
    .replace(/\r\n/g, '\n')
    .replace(BIDI_AND_ZERO_WIDTH_RE, '')
    .replace(HTML_COMMENT_RE, ' ')
    .replace(SCRIPT_STYLE_RE, ' ')
    .replace(BADGE_LINK_RE, ' ')
    .replace(IMAGE_MD_RE, ' ')
    .replace(HTML_TAG_RE, ' ')
    .replace(MD_LINK_RE, '$1')
    .replace(/`{3,}/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  cleaned = redactDiagnosticText(cleaned);
  const limit = Math.max(0, Math.floor(maxChars));
  if (cleaned.length <= limit) return cleaned;
  if (limit <= 3) return cleaned.slice(0, limit);
  return `${cleaned.slice(0, limit - 3).trimEnd()}...`;
}

export function inspectUntrustedRepoText(text: string): RadarRepoSafetyReport {
  const normalized = (text ?? '').replace(BIDI_AND_ZERO_WIDTH_RE, '');
  const injectionFlags: string[] = [];
  for (const rule of INJECTION_RULES) {
    if (rule.re.test(normalized)) {
      injectionFlags.push(rule.flag);
    }
  }
  const secretFlags = detectSecretPatterns(normalized);
  const warnings: string[] = [];
  if (injectionFlags.length > 0) {
    warnings.push(`Phát hiện mẫu đáng ngờ/prompt-injection đã được lọc bỏ (${injectionFlags.join(', ')}).`);
  }
  if (secretFlags.length > 0) {
    warnings.push(`Phát hiện mẫu secret đã được che (${secretFlags.join(', ')}).`);
  }
  return {
    passed: injectionFlags.length === 0 && secretFlags.length === 0,
    injectionFlags,
    secretFlags,
    ...(injectionFlags.length > 0
      && secretFlags.length === 0
      && injectionFlags.every((flag) => PIPE_TO_SHELL_FLAGS.has(flag))
      && hasOnlyPlainInstallScripts(normalized)
      ? { installScriptOnly: true }
      : {}),
    warnings,
  };
}

function stripUnsafeLines(rawText: string): string {
  if (!rawText) return '';
  const safeLines: string[] = [];
  for (const line of rawText.replace(/\r\n/g, '\n').split('\n')) {
    const hasInjection = INJECTION_RULES.some((rule) => rule.re.test(line));
    if (hasInjection) continue;
    safeLines.push(line);
  }
  return safeLines.join('\n');
}

function extractSafeReadmeBullets(rawReadme: string, maxBullets: number): string[] {
  if (!rawReadme) return [];
  const safeReadme = stripUnsafeLines(rawReadme);
  const cleaned = safeReadme
    .replace(BIDI_AND_ZERO_WIDTH_RE, '')
    .replace(HTML_COMMENT_RE, ' ')
    .replace(SCRIPT_STYLE_RE, ' ')
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(BADGE_LINK_RE, ' ')
    .replace(IMAGE_MD_RE, ' ')
    .replace(HTML_TAG_RE, ' ')
    .replace(MD_LINK_RE, '$1');

  const lines = cleaned.split('\n');
  const bullets: string[] = [];
  const seen = new Set<string>();
  let inInterestingSection = false;

  const pushBullet = (rawCandidate: string): void => {
    const trimmed = sanitizeUntrustedText(
      rawCandidate.replace(/^[*\-•+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/^#+\s*/, ''),
      180,
    );
    if (trimmed.length < 18) return;
    if (UNSAFE_SHELL_LINE_RE.test(trimmed)) return;
    if (/^https?:\/\/\S+$/i.test(trimmed)) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    bullets.push(trimmed);
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,3}\s+/.test(line)) {
      inInterestingSection = INTERESTING_HEADING_RE.test(line);
      continue;
    }
    if (inInterestingSection && /^(?:[*\-•+]|\d+[.)])\s+/.test(line)) {
      pushBullet(line);
      if (bullets.length >= maxBullets) return bullets;
    }
  }

  // Fallback: pull any clean markdown bullets if no matching heading was found.
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^(?:[*\-•+]|\d+[.)])\s+/.test(line)) {
      pushBullet(line);
      if (bullets.length >= maxBullets) return bullets;
    }
  }

  return bullets;
}

export function deriveSuggestedSkillSlug(repoFullName: string): string {
  const cleaned = repoFullName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const raw = `radar-${cleaned || 'repo'}`.slice(0, 64).replace(/-+$/g, '');
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(raw) ? raw : 'radar-repo-pattern';
}

export function computeRepoFingerprint(repoFullName: string, pushedAt: string | null, stars: number): string {
  const starsBucket = Math.floor(Math.max(0, stars) / 50) * 50;
  const payload = `${repoFullName.toLowerCase()}|${pushedAt ?? ''}|${starsBucket}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 16);
}

export interface ExtractedRepoLearnings {
  description: string;
  signals: string[];
  whyItMatters: string;
  learnings: string[];
  suggestedSkillSlug: string;
  fingerprint: string;
  safety: RadarRepoSafetyReport;
}

export function extractRepoLearnings(
  raw: RadarRepoRaw,
  readmeText: string,
  matchedProfiles: readonly string[],
  lang: RadarLang,
): ExtractedRepoLearnings {
  const rawDesc = raw.description ?? '';
  const combinedRaw = [raw.full_name, rawDesc, ...(raw.topics ?? []), readmeText].join('\n');
  const safety = inspectUntrustedRepoText(combinedRaw);

  const safeDesc = sanitizeUntrustedText(stripUnsafeLines(rawDesc), 260);
  const safeReadme = stripUnsafeLines(readmeText);
  const signalCorpus = [
    raw.full_name,
    safeDesc,
    raw.language ?? '',
    ...(raw.topics ?? []),
    safeReadme.slice(0, 4000),
  ].join(' ');

  const signalsSet = new Set<string>();
  if (raw.language?.trim()) {
    signalsSet.add(raw.language.trim().toLowerCase());
  }
  const licenseId = raw.license?.spdx_id?.trim() || null;
  if (licenseId && /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC)$/i.test(licenseId)) {
    signalsSet.add('permissive-license');
  }
  for (const rule of SIGNAL_RULES) {
    if (rule.re.test(signalCorpus)) {
      signalsSet.add(rule.signal);
    }
  }
  const signals = [...signalsSet].slice(0, 8);

  const learnings: string[] = [];
  if (safeDesc) {
    learnings.push(
      lang === 'vi'
        ? `Mô tả cốt lõi: ${safeDesc}`
        : `Core focus: ${safeDesc}`,
    );
  }
  for (const bullet of extractSafeReadmeBullets(rawReadmeSafe(readmeText), 3)) {
    if (learnings.length >= 4) break;
    learnings.push(bullet);
  }
  if (learnings.length < 2 && (raw.topics?.length ?? 0) > 0) {
    const topicSummary = (raw.topics ?? []).slice(0, 6).join(', ');
    learnings.push(
      lang === 'vi'
        ? `Chủ đề nổi bật để đối chiếu kiến trúc: ${topicSummary}.`
        : `Notable topics for architecture review: ${topicSummary}.`,
    );
  }
  if (learnings.length === 0) {
    learnings.push(
      lang === 'vi'
        ? 'Cần xem nhanh README/cấu trúc thư mục để đánh giá khả năng áp dụng.'
        : 'Review README and repository layout to assess reusable patterns.',
    );
  }

  const starsFormatted = Math.max(0, Math.floor(raw.stargazers_count)).toLocaleString('en-US');
  const profilesText = matchedProfiles.length > 0 ? matchedProfiles.join(', ') : 'radar';
  const licenseText = licenseId && licenseId !== 'NOASSERTION' ? licenseId : (lang === 'vi' ? 'chưa rõ license' : 'unknown license');
  const whyItMatters = lang === 'vi'
    ? `Khớp chủ đề [${profilesText}] với ${starsFormatted}★ (${raw.language ?? 'đa ngôn ngữ'}, ${licenseText}); phù hợp khảo sát chỉ-đọc để rút ra pattern.`
    : `Matches [${profilesText}] with ${starsFormatted}★ (${raw.language ?? 'multi-language'}, ${licenseText}); worth a read-only pattern review.`;

  const pushedAt = raw.pushed_at?.trim() || null;
  return {
    description: safeDesc,
    signals,
    whyItMatters,
    learnings: learnings.slice(0, 4),
    suggestedSkillSlug: deriveSuggestedSkillSlug(raw.full_name),
    fingerprint: computeRepoFingerprint(raw.full_name, pushedAt, raw.stargazers_count),
    safety,
  };
}

function rawReadmeSafe(readmeText: string): string {
  return readmeText.length > 16_000 ? readmeText.slice(0, 16_000) : readmeText;
}
