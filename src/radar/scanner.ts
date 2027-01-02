import fs from 'node:fs';
import path from 'node:path';
import {
  assertNotSensitiveWrite,
  assertPathWithinRoot,
  isSensitivePath,
  redactDiagnosticText,
  redactDiagnosticUnknown,
  SafetyError,
} from '../safety/guard.ts';
import {
  ALLOWED_GITHUB_API_ORIGIN,
  loadRadarConfigFile,
  resolveDefaultRadarConfigPath,
} from './config.ts';
import { extractRepoLearnings } from './extractor.ts';
import type {
  RadarConfig,
  RadarFetchLike,
  RadarRepoItem,
  RadarRepoRaw,
  RadarScanOptions,
  RadarScanResult,
  RadarSeenState,
  RadarTopicProfile,
} from './types.ts';

// 50 results are about 280 KB; 100 would not fit in MAX_SEARCH_RESPONSE_BYTES.
const SEARCH_PAGE_SIZE = 50;
const MAX_SEARCH_PAGES = 3;
const MAX_SEARCH_RESPONSE_BYTES = 512 * 1024;
const MAX_README_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DAY_MS = 86_400_000;
const FAST_STARS_MAX_AGE_DAYS = 90;
const FAST_STARS_PER_DAY = 100;

interface FixtureFile {
  repos: RadarRepoRaw[];
  readmes?: Record<string, string>;
}

interface CandidateAggregate {
  raw: RadarRepoRaw;
  matchedProfiles: Set<string>;
}

function formatIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function buildSearchQuery(profile: RadarTopicProfile, config: RadarConfig, pushedSince: string, minStars: number): string {
  const parts: string[] = [];
  if (profile.topics.length > 0) {
    // GitHub Search API returns 0 results or HTTP 422 for `topic:a OR topic:b` / parenthesized topic clauses.
    // Use the profile's primary topic so each profile makes 1 valid, rate-limit-friendly search request.
    parts.push(`topic:${profile.topics[0]}`);
  } else if (profile.keywords && profile.keywords.length > 0) {
    parts.push(profile.keywords.slice(0, 3).map((kw) => `"${kw.replace(/"/g, '')}"`).join(' '));
  }
  parts.push(`pushed:>=${pushedSince}`);
  parts.push(`stars:>=${minStars}`);
  if (config.excludeForks) parts.push('fork:false');
  if (config.excludeArchived) parts.push('archived:false');
  return parts.join(' ');
}

function computeRepoScore(
  raw: RadarRepoRaw,
  matchedProfileCount: number,
  nowMs: number,
  windowDays: number,
): number {
  const starScore = Math.log10(Math.max(10, raw.stargazers_count)) * 20;
  let recencyScore = 0;
  if (raw.pushed_at) {
    const pushedMs = Date.parse(raw.pushed_at);
    if (Number.isFinite(pushedMs)) {
      const ageDays = Math.max(0, (nowMs - pushedMs) / DAY_MS);
      const ratio = Math.max(0, 1 - ageDays / Math.max(1, windowDays * 2));
      recencyScore = ratio * 20;
    }
  }
  const profileBonus = Math.min(20, Math.max(0, matchedProfileCount - 1) * 10);
  const licenseId = raw.license?.spdx_id ?? '';
  const licenseBonus = /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC)$/i.test(licenseId) ? 5 : 0;
  return Number((starScore + recencyScore + profileBonus + licenseBonus).toFixed(2));
}

/** "discord-bot" also matches "Discord bot", "discord_bot" and the plural. Expects lower-cased text. */
function mentions(text: string, term: string): boolean {
  const pattern = term.toLowerCase().split(/[\s_-]+/).filter(Boolean)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s_-]*');
  return pattern !== '' && new RegExp(`(^|[^a-z0-9])${pattern}s?($|[^a-z0-9])`).test(text);
}

function repoText(raw: RadarRepoRaw): string {
  return [raw.full_name, raw.description ?? '', ...(raw.topics ?? []).slice(0, 10)].join(' ').toLowerCase();
}

function isFastStars(raw: RadarRepoRaw, nowMs: number): boolean {
  const createdMs = Date.parse(raw.created_at ?? '');
  if (!Number.isFinite(createdMs)) return false;
  const ageDays = Math.max(1, (nowMs - createdMs) / DAY_MS);
  return ageDays <= FAST_STARS_MAX_AGE_DAYS && raw.stargazers_count / ageDays >= FAST_STARS_PER_DAY;
}

function resolveSeenFilePath(rootDir: string): string {
  const target = path.join(rootDir, 'data', 'radar', 'seen.json');
  assertNotSensitiveWrite([target]);
  return assertPathWithinRoot(rootDir, target, { resolveSymlinks: true });
}

function readSeenState(seenPath: string, ttlDays: number, nowMs: number): RadarSeenState {
  if (!fs.existsSync(seenPath)) {
    return { schemaVersion: 1, updatedAt: new Date(nowMs).toISOString(), repos: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(seenPath, 'utf8')) as Partial<RadarSeenState>;
    const repos: RadarSeenState['repos'] = {};
    const ttlMs = ttlDays * DAY_MS;
    if (raw && typeof raw.repos === 'object' && raw.repos !== null) {
      for (const [name, entry] of Object.entries(raw.repos)) {
        if (!entry || typeof entry.seenAt !== 'string') continue;
        const seenMs = Date.parse(entry.seenAt);
        if (!Number.isFinite(seenMs)) continue;
        if (ttlDays > 0 && nowMs - seenMs > ttlMs) continue;
        repos[name.toLowerCase()] = {
          seenAt: entry.seenAt,
          fingerprint: typeof entry.fingerprint === 'string' ? entry.fingerprint : '',
        };
      }
    }
    return {
      schemaVersion: 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date(nowMs).toISOString(),
      repos,
    };
  } catch {
    return { schemaVersion: 1, updatedAt: new Date(nowMs).toISOString(), repos: {} };
  }
}

function writeSeenStateAtomic(seenPath: string, state: RadarSeenState): void {
  assertNotSensitiveWrite([seenPath]);
  const dir = path.dirname(seenPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${seenPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, seenPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}

function matchesProfileOffline(raw: RadarRepoRaw, profile: RadarTopicProfile): boolean {
  const repoTopics = new Set((raw.topics ?? []).map((t) => t.toLowerCase()));
  for (const t of profile.topics) {
    if (repoTopics.has(t.toLowerCase())) return true;
  }
  const corpus = `${raw.full_name} ${raw.description ?? ''}`.toLowerCase();
  for (const kw of profile.keywords ?? []) {
    if (kw.trim() && corpus.includes(kw.trim().toLowerCase())) return true;
  }
  return false;
}

/** Repos without a detected language are kept: GitHub leaves it empty for docs-heavy projects. */
function matchesProfileLanguage(raw: RadarRepoRaw, profile: RadarTopicProfile): boolean {
  const language = raw.language?.trim().toLowerCase();
  if (!language || !profile.languages?.length) return true;
  return profile.languages.some((l) => l.toLowerCase() === language);
}

function sanitizeGitHubUrl(url: string, repoFullName: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' && parsed.hostname === 'github.com') {
      return parsed.toString();
    }
  } catch {
    // Fallback below
  }
  return `https://github.com/${repoFullName}`;
}

async function fetchBoundedText(
  fetchImpl: RadarFetchLike,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ ok: boolean; status: number; text: string; resetHeader: string | null }> {
  const parsed = new URL(url);
  if (parsed.origin !== ALLOWED_GITHUB_API_ORIGIN) {
    throw new SafetyError(`Blocked non-GitHub API request origin: ${parsed.origin}`);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: controller.signal,
    });
    const resetHeader = res.headers.get('x-ratelimit-reset');
    const rawText = await res.text();
    const capped = rawText.length > maxBytes ? rawText.slice(0, maxBytes) : rawText;
    return {
      ok: res.ok,
      status: res.status,
      text: capped,
      resetHeader,
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildGitHubHeaders(config: RadarConfig, env: Record<string, string | undefined>): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'the-core-radar/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = env[config.tokenEnvVar]?.trim();
  if (token && config.apiBaseUrl === ALLOWED_GITHUB_API_ORIGIN) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function normalizeDefaultFetch(): RadarFetchLike {
  return async (url, init) => {
    const res = await globalThis.fetch(url, init);
    return {
      ok: res.ok,
      status: res.status,
      headers: res.headers,
      text: () => res.text(),
    };
  };
}

function formatRateLimitWarning(profileId: string, status: number, resetHeader: string | null): string {
  let resetNote = '';
  if (resetHeader && /^\d+$/.test(resetHeader.trim())) {
    const resetIso = new Date(Number(resetHeader.trim()) * 1000).toISOString();
    resetNote = ` (reset: ${resetIso})`;
  }
  return `GitHub API rate limit/access denied for profile "${profileId}" (HTTP ${status})${resetNote}.`;
}

function decodeBase64Readme(jsonText: string): string {
  try {
    const parsed = JSON.parse(jsonText) as { content?: unknown; encoding?: unknown };
    if (parsed.encoding === 'base64' && typeof parsed.content === 'string') {
      const normalized = parsed.content.replace(/\s+/g, '');
      return Buffer.from(normalized, 'base64').toString('utf8').slice(0, 16_000);
    }
    if (typeof parsed.content === 'string') {
      return parsed.content.slice(0, 16_000);
    }
  } catch {
    // Return empty string on malformed README JSON.
  }
  return '';
}

export async function scanHotRepos(options: RadarScanOptions): Promise<RadarScanResult> {
  const rootDir = path.resolve(options.rootDir);
  const configPath = options.configPath
    ? path.resolve(options.configPath)
    : resolveDefaultRadarConfigPath(rootDir);
  const config = loadRadarConfigFile(configPath);

  const nowMs = options.nowMs ?? Date.now();
  const windowDays = options.windowDays ?? config.windowDays;
  const minStars = options.minStars ?? config.minStars;
  const limit = options.limit ?? config.maxResults;
  const lang = options.lang ?? config.lang;
  const fetchReadme = options.fetchReadme ?? config.fetchReadme;
  const dryRun = Boolean(options.dryRun);
  const noState = Boolean(options.noState);
  const includeSeen = Boolean(options.includeSeen);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = options.env ?? process.env;

  const selectedIds = options.topicIds && options.topicIds.length > 0
    ? new Set(options.topicIds.map((id) => id.trim().toLowerCase()).filter(Boolean))
    : null;
  const activeProfiles = selectedIds
    ? config.profiles.filter((p) => selectedIds.has(p.id.toLowerCase()))
    : [...config.profiles];

  if (activeProfiles.length === 0) {
    throw new Error(
      `No matching radar topic profiles found (requested: ${[...(selectedIds ?? [])].join(', ')}).`,
    );
  }

  const seenPath = resolveSeenFilePath(rootDir);
  const seenState = readSeenState(seenPath, config.seenTtlDays, nowMs);
  const excludeSet = new Set(config.excludeRepos.map((r) => r.toLowerCase()));
  const isExcluded = (raw: RadarRepoRaw): boolean =>
    excludeSet.has(raw.full_name.toLowerCase())
    || (config.excludeArchived && Boolean(raw.archived))
    || (config.excludeForks && Boolean(raw.fork))
    || raw.stargazers_count < minStars
    || (config.avoidTerms ?? []).some((term) => mentions(repoText(raw), term));
  const byRelevance = config.rankBy === 'relevance';
  const terms = byRelevance
    ? [...new Set(activeProfiles.flatMap((p) => [...p.topics, ...(p.keywords ?? [])]).map((t) => t.toLowerCase()))]
    : [];
  const countHits = (raw: RadarRepoRaw): number => terms.filter((term) => mentions(repoText(raw), term)).length;
  // Weak matches must not end the paging early: the caller would drop them anyway.
  const neededHits = Math.min(2, terms.length);
  const isSeen = (key: string): boolean => !includeSeen && Boolean(seenState.repos[key]);
  const warnings: string[] = [];
  const aggregates = new Map<string, CandidateAggregate>();
  const fixtureReadmes = new Map<string, string>();
  let source: 'github' | 'fixture' = 'github';
  let candidatesEvaluated = 0;

  if (options.fixturePath) {
    source = 'fixture';
    const rawFixturePath = path.resolve(rootDir, options.fixturePath);
    if (isSensitivePath(rawFixturePath)) {
      throw new SafetyError(`Reading sensitive fixture path blocked: ${options.fixturePath}`);
    }
    const safeFixturePath = assertPathWithinRoot(rootDir, rawFixturePath, { resolveSymlinks: true });
    if (!fs.existsSync(safeFixturePath)) {
      throw new Error(`Radar fixture file not found: ${redactDiagnosticText(options.fixturePath)}`);
    }
    const fixture = JSON.parse(fs.readFileSync(safeFixturePath, 'utf8')) as FixtureFile;
    if (!fixture || !Array.isArray(fixture.repos)) {
      throw new Error('Radar fixture JSON must contain a "repos" array.');
    }
    if (fixture.readmes && typeof fixture.readmes === 'object') {
      for (const [k, v] of Object.entries(fixture.readmes)) {
        if (typeof v === 'string') {
          fixtureReadmes.set(k.toLowerCase(), v);
        }
      }
    }
    for (const raw of fixture.repos) {
      if (!raw || typeof raw.full_name !== 'string' || !raw.full_name.includes('/')) continue;
      candidatesEvaluated++;
      const matched = activeProfiles.filter((p) => matchesProfileOffline(raw, p) && matchesProfileLanguage(raw, p)).map((p) => p.id);
      if (matched.length === 0) continue;
      const key = raw.full_name.toLowerCase();
      const existing = aggregates.get(key);
      if (existing) {
        for (const id of matched) existing.matchedProfiles.add(id);
      } else {
        aggregates.set(key, { raw, matchedProfiles: new Set(matched) });
      }
    }
  } else {
    const fetchImpl = options.fetchImpl ?? normalizeDefaultFetch();
    const headers = buildGitHubHeaders(config, env);
    const pushedSince = formatIsoDate(nowMs - windowDays * DAY_MS);
    let succeededProfiles = 0;
    let lastErrorMessage = '';

    for (const profile of activeProfiles) {
      const q = buildSearchQuery(profile, config, pushedSince, minStars);
      let usable = 0;
      // Results are sorted by stars, so excluded and seen repos pile up on page 1. Go deeper only when needed.
      for (let page = 1; page <= MAX_SEARCH_PAGES && usable < limit; page++) {
        const url = `${config.apiBaseUrl}/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${SEARCH_PAGE_SIZE}&page=${page}`;
        try {
          const res = await fetchBoundedText(fetchImpl, url, headers, timeoutMs, MAX_SEARCH_RESPONSE_BYTES);
          if (!res.ok) {
            const warn = res.status === 403 || res.status === 429
              ? formatRateLimitWarning(profile.id, res.status, res.resetHeader)
              : `GitHub API returned HTTP ${res.status} for profile "${profile.id}".`;
            warnings.push(warn);
            lastErrorMessage = warn;
            break;
          }
          const body = JSON.parse(res.text) as { items?: RadarRepoRaw[] };
          if (page === 1) succeededProfiles++;
          const items = Array.isArray(body.items) ? body.items : [];
          for (const raw of items) {
            if (!raw || typeof raw.full_name !== 'string' || !raw.full_name.includes('/')) continue;
            candidatesEvaluated++;
            if (!matchesProfileLanguage(raw, profile)) continue;
            const key = raw.full_name.toLowerCase();
            const existing = aggregates.get(key);
            if (existing) {
              existing.matchedProfiles.add(profile.id);
              continue;
            }
            aggregates.set(key, { raw, matchedProfiles: new Set([profile.id]) });
            if (!isExcluded(raw) && !isSeen(key) && countHits(raw) >= neededHits) usable++;
          }
          if (items.length < SEARCH_PAGE_SIZE) break;
        } catch (err) {
          if (err instanceof SafetyError) throw err;
          const msg = redactDiagnosticText(err instanceof Error ? err.message : String(err));
          const warn = `Radar search failed for profile "${profile.id}": ${msg}`;
          warnings.push(warn);
          lastErrorMessage = warn;
          break;
        }
      }
    }

    if (succeededProfiles === 0 && aggregates.size === 0 && lastErrorMessage) {
      // Surface clean partial/rate-limit result only on 403/429; throw on hard network failure.
      if (!/rate limit/i.test(lastErrorMessage)) {
        throw new Error(lastErrorMessage);
      }
    }
  }

  let skippedSeenCount = 0;
  let skippedExcludedCount = 0;
  const scored: Array<{ raw: RadarRepoRaw; matchedProfiles: string[]; score: number; hits: number }> = [];
  const pushedCutoffMs = nowMs - windowDays * DAY_MS;

  for (const [key, agg] of aggregates.entries()) {
    const raw = agg.raw;
    if (isExcluded(raw)) {
      skippedExcludedCount++;
      continue;
    }
    if (source === 'fixture' && raw.pushed_at) {
      const pushedMs = Date.parse(raw.pushed_at);
      if (Number.isFinite(pushedMs) && pushedMs < pushedCutoffMs) {
        skippedExcludedCount++;
        continue;
      }
    }
    if (isSeen(key)) {
      skippedSeenCount++;
      continue;
    }
    const matchedProfiles = [...agg.matchedProfiles].sort();
    scored.push({
      raw,
      matchedProfiles,
      score: computeRepoScore(raw, matchedProfiles.length, nowMs, windowDays),
      hits: countHits(raw),
    });
  }

  scored.sort((a, b) => b.hits - a.hits || b.score - a.score || b.raw.stargazers_count - a.raw.stargazers_count || a.raw.full_name.localeCompare(b.raw.full_name));
  const picked = scored.slice(0, limit);

  const items: RadarRepoItem[] = [];
  const fetchImpl = source === 'github' && fetchReadme ? (options.fetchImpl ?? normalizeDefaultFetch()) : null;
  const headers = source === 'github' && fetchReadme ? buildGitHubHeaders(config, env) : null;

  for (const entry of picked) {
    const key = entry.raw.full_name.toLowerCase();
    let readmeText = '';
    if (fetchReadme) {
      if (source === 'fixture') {
        readmeText = fixtureReadmes.get(key) ?? '';
      } else if (fetchImpl && headers) {
        const [owner, repo] = entry.raw.full_name.split('/');
        if (owner && repo) {
          const url = `${config.apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`;
          try {
            const res = await fetchBoundedText(fetchImpl, url, headers, timeoutMs, MAX_README_RESPONSE_BYTES);
            if (res.ok) {
              readmeText = decodeBase64Readme(res.text);
            } else if (res.status === 403 || res.status === 429) {
              warnings.push(formatRateLimitWarning(`readme:${entry.raw.full_name}`, res.status, res.resetHeader));
            }
          } catch (err) {
            if (err instanceof SafetyError) throw err;
            warnings.push(
              `Skipped README for "${entry.raw.full_name}": ${redactDiagnosticText(err instanceof Error ? err.message : String(err))}`,
            );
          }
        }
      }
    }

    const extracted = extractRepoLearnings(entry.raw, readmeText, entry.matchedProfiles, lang);
    items.push({
      repoFullName: entry.raw.full_name,
      htmlUrl: sanitizeGitHubUrl(entry.raw.html_url, entry.raw.full_name),
      description: extracted.description,
      stars: Math.max(0, Math.floor(entry.raw.stargazers_count)),
      forks: Math.max(0, Math.floor(entry.raw.forks_count ?? 0)),
      language: entry.raw.language?.trim() || null,
      license: entry.raw.license?.spdx_id?.trim() || null,
      topics: (entry.raw.topics ?? []).slice(0, 10),
      pushedAt: entry.raw.pushed_at?.trim() || null,
      createdAt: entry.raw.created_at?.trim() || null,
      ownerType: entry.raw.owner?.type === 'Organization' || entry.raw.owner?.type === 'User' ? entry.raw.owner.type : null,
      fastStars: isFastStars(entry.raw, nowMs),
      matchedProfiles: entry.matchedProfiles,
      score: entry.score,
      signals: extracted.signals,
      whyItMatters: extracted.whyItMatters,
      learnings: extracted.learnings,
      suggestedSkillSlug: extracted.suggestedSkillSlug,
      fingerprint: extracted.fingerprint,
      safety: extracted.safety,
    });
  }

  let stateUpdated = false;
  if (!dryRun && !noState && items.length > 0) {
    const nextIso = new Date(nowMs).toISOString();
    const nextState: RadarSeenState = {
      schemaVersion: 1,
      updatedAt: nextIso,
      repos: { ...seenState.repos },
    };
    for (const item of items) {
      nextState.repos[item.repoFullName.toLowerCase()] = {
        seenAt: nextIso,
        fingerprint: item.fingerprint,
      };
    }
    writeSeenStateAtomic(seenPath, nextState);
    stateUpdated = true;
  }

  const result: RadarScanResult = {
    ok: true,
    readOnly: true,
    source,
    scannedAt: new Date(nowMs).toISOString(),
    configPath,
    windowDays,
    minStars,
    limit,
    lang,
    profilesScanned: activeProfiles.map((p) => p.id),
    dryRun,
    stateUpdated,
    candidatesEvaluated,
    skippedSeenCount,
    skippedExcludedCount,
    items,
    warnings,
  };

  return redactDiagnosticUnknown(result) as RadarScanResult;
}
