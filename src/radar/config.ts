import fs from 'node:fs';
import path from 'node:path';
import { ConfigValidationError } from '../config/loader.ts';
import type { ValidationResult } from '../config/types.ts';
import {
  assertNoSecretLeak,
  isSensitivePath,
  redactDiagnosticText,
  SafetyError,
} from '../safety/guard.ts';
import type { RadarConfig, RadarLang, RadarTopicProfile } from './types.ts';

export const RADAR_SCHEMA_VERSION = 1;
export const ALLOWED_GITHUB_API_ORIGIN = 'https://api.github.com';
export const DEFAULT_RADAR_TOKEN_ENV_VAR = 'GITHUB_TOKEN';

const ENV_VAR_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const PROFILE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const REPO_FULL_NAME_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_TOPIC_OR_LANG_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,48}$/;
const FORBIDDEN_SECRET_KEYS = new Set([
  'token',
  'apikey',
  'api_key',
  'secret',
  'password',
  'authorization',
  'privatekey',
  'private_key',
  'accesstoken',
  'access_token',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertNoForbiddenSecretKeys(value: unknown, trail: string): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoForbiddenSecretKeys(value[i], `${trail}[${i}]`);
    }
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, val] of Object.entries(value)) {
    const normalizedKey = key.toLowerCase();
    if (FORBIDDEN_SECRET_KEYS.has(normalizedKey)) {
      throw new SafetyError(`Inline secret key "${trail ? `${trail}.` : ''}${key}" is forbidden in radar config.`);
    }
    if (typeof val === 'string' && val.trim()) {
      assertNoSecretLeak(val, `radar config (${trail ? `${trail}.` : ''}${key})`);
    } else {
      assertNoForbiddenSecretKeys(val, trail ? `${trail}.${key}` : key);
    }
  }
}

export function resolveDefaultRadarConfigPath(rootDir: string): string {
  const localPath = path.join(rootDir, 'config', 'radar.local.json');
  if (fs.existsSync(localPath)) {
    return localPath;
  }
  return path.join(rootDir, 'config', 'radar.example.json');
}

function validateGitHubApiBaseUrl(raw: unknown): string {
  if (raw === undefined) {
    return ALLOWED_GITHUB_API_ORIGIN;
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SafetyError('radar config apiBaseUrl must be https://api.github.com.');
  }
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (/[\s\\]/.test(trimmed)) {
    throw new SafetyError(`radar config apiBaseUrl contains invalid characters: ${redactDiagnosticText(trimmed)}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SafetyError(`radar config apiBaseUrl is not a valid URL: ${redactDiagnosticText(trimmed)}`);
  }
  if (parsed.username || parsed.password) {
    throw new SafetyError('radar config apiBaseUrl must not contain embedded credentials.');
  }
  if (parsed.origin !== ALLOWED_GITHUB_API_ORIGIN || parsed.pathname !== '/') {
    throw new SafetyError(
      `radar config apiBaseUrl must be strictly ${ALLOWED_GITHUB_API_ORIGIN} (got ${parsed.origin}).`,
    );
  }
  return ALLOWED_GITHUB_API_ORIGIN;
}

function validateIntRange(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
  label: string,
  errors: string[],
): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    errors.push(`${label} must be an integer between ${min} and ${max}.`);
    return fallback;
  }
  return raw;
}

function validateStringList(
  raw: unknown,
  label: string,
  re: RegExp | null,
  errors: string[],
): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push(`${label} must be an array of strings.`);
    return [];
  }
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item !== 'string' || !item.trim()) {
      errors.push(`${label}[${i}] must be a non-empty string.`);
      continue;
    }
    const trimmed = item.trim();
    if (re && !re.test(trimmed)) {
      errors.push(`${label}[${i}] has invalid value "${trimmed}".`);
      continue;
    }
    out.push(trimmed);
  }
  return out;
}

function validateProfiles(raw: unknown, errors: string[]): RadarTopicProfile[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push('profiles must be a non-empty array.');
    return [];
  }
  const seenIds = new Set<string>();
  const profiles: RadarTopicProfile[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const label = `profiles[${i}]`;
    if (!isPlainObject(item)) {
      errors.push(`${label} must be an object.`);
      continue;
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!PROFILE_ID_RE.test(id)) {
      errors.push(`${label}.id must match ${PROFILE_ID_RE.source}.`);
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`${label}.id "${id}" is duplicated.`);
      continue;
    }
    seenIds.add(id);

    const profileLabel = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id;
    const topics = validateStringList(item.topics, `${label}.topics`, SAFE_TOPIC_OR_LANG_RE, errors);
    const languages = validateStringList(item.languages, `${label}.languages`, SAFE_TOPIC_OR_LANG_RE, errors);
    const keywords = validateStringList(item.keywords, `${label}.keywords`, null, errors)
      .map((kw) => kw.slice(0, 48));

    if (topics.length === 0 && keywords.length === 0) {
      errors.push(`${label} must specify at least one topic or keyword.`);
      continue;
    }

    profiles.push({
      id,
      label: profileLabel,
      topics,
      ...(languages.length > 0 ? { languages } : {}),
      ...(keywords.length > 0 ? { keywords } : {}),
    });
  }
  return profiles;
}

export function validateRadarConfig(raw: unknown): ValidationResult<RadarConfig> {
  // Fail closed with SafetyError for inline secrets or disallowed API hosts.
  assertNoForbiddenSecretKeys(raw, '');

  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Radar config root must be a JSON object.'] };
  }

  const schemaVersion = raw.schemaVersion;
  if (schemaVersion !== RADAR_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${RADAR_SCHEMA_VERSION}.`);
  }

  const source = raw.source ?? 'github';
  if (source !== 'github') {
    errors.push('source must be "github".');
  }

  const apiBaseUrl = validateGitHubApiBaseUrl(raw.apiBaseUrl);

  const tokenEnvVar = raw.tokenEnvVar === undefined
    ? DEFAULT_RADAR_TOKEN_ENV_VAR
    : (typeof raw.tokenEnvVar === 'string' ? raw.tokenEnvVar.trim() : '');
  if (!ENV_VAR_NAME_RE.test(tokenEnvVar)) {
    errors.push('tokenEnvVar must be an uppercase environment variable name (e.g. GITHUB_TOKEN).');
  }

  const windowDays = validateIntRange(raw.windowDays, 7, 1, 90, 'windowDays', errors);
  const minStars = validateIntRange(raw.minStars, 100, 0, 1_000_000, 'minStars', errors);
  const maxResults = validateIntRange(raw.maxResults, 5, 1, 20, 'maxResults', errors);
  const seenTtlDays = validateIntRange(raw.seenTtlDays, 30, 0, 365, 'seenTtlDays', errors);

  const fetchReadme = raw.fetchReadme === undefined ? true : Boolean(raw.fetchReadme);
  if (raw.fetchReadme !== undefined && typeof raw.fetchReadme !== 'boolean') {
    errors.push('fetchReadme must be a boolean.');
  }
  const excludeArchived = raw.excludeArchived === undefined ? true : Boolean(raw.excludeArchived);
  if (raw.excludeArchived !== undefined && typeof raw.excludeArchived !== 'boolean') {
    errors.push('excludeArchived must be a boolean.');
  }
  const excludeForks = raw.excludeForks === undefined ? true : Boolean(raw.excludeForks);
  if (raw.excludeForks !== undefined && typeof raw.excludeForks !== 'boolean') {
    errors.push('excludeForks must be a boolean.');
  }

  const excludeRepos = validateStringList(raw.excludeRepos, 'excludeRepos', REPO_FULL_NAME_RE, errors)
    .map((r) => r.toLowerCase());

  const rawLang = raw.lang ?? 'vi';
  let lang: RadarLang = 'vi';
  if (rawLang === 'vi' || rawLang === 'en') {
    lang = rawLang;
  } else {
    errors.push('lang must be "vi" or "en".');
  }

  const profiles = validateProfiles(raw.profiles, errors);

  const rankBy = raw.rankBy ?? 'score';
  if (rankBy !== 'score' && rankBy !== 'relevance') {
    errors.push('rankBy must be "score" or "relevance".');
  }
  const avoidTerms = validateStringList(raw.avoidTerms, 'avoidTerms', null, errors)
    .map((term) => term.slice(0, 48));

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      schemaVersion: RADAR_SCHEMA_VERSION,
      source: 'github',
      apiBaseUrl,
      tokenEnvVar,
      windowDays,
      minStars,
      maxResults,
      fetchReadme,
      excludeArchived,
      excludeForks,
      excludeRepos,
      seenTtlDays,
      lang,
      profiles,
      ...(rankBy === 'relevance' ? { rankBy: 'relevance' as const } : {}),
      ...(avoidTerms.length > 0 ? { avoidTerms } : {}),
    },
  };
}

export function loadRadarConfigFile(configPath: string): RadarConfig {
  const trimmed = configPath.trim();
  if (!trimmed) {
    throw new ConfigValidationError(['Radar config path must be non-empty.']);
  }
  if (isSensitivePath(trimmed)) {
    throw new SafetyError(`Reading sensitive path blocked for radar config: ${trimmed}`);
  }
  if (!fs.existsSync(trimmed)) {
    throw new ConfigValidationError([`Radar config file not found: ${redactDiagnosticText(trimmed)}`]);
  }
  const rawText = fs.readFileSync(trimmed, 'utf8');
  assertNoSecretLeak(rawText, 'radar config');

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigValidationError([`Radar config is invalid JSON: ${redactDiagnosticText(msg)}`]);
  }

  const validation = validateRadarConfig(parsed);
  if (!validation.ok) {
    throw new ConfigValidationError(validation.errors);
  }
  return validation.value;
}
