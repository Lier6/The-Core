import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const USER_HOME_TOKEN = '<USER_HOME>';

export class SafetyError extends Error {
  readonly code = 'SAFETY_BLOCKED' as const;

  constructor(message: string) {
    super(redactSensitiveText(message));
    this.name = 'SafetyError';
  }
}

const SAFE_ENV_TEMPLATE_RE = /^(?:\.env|[^/]+\.env)\.(example|sample|template)$/;
const SENSITIVE_KEY_EXT_RE = /\.(pem|key|p12|pfx|jks|secret|secrets)$/;
const SENSITIVE_SSH_KEY_RE = /^id_(rsa|ed25519|ecdsa|dsa)$/;
const SENSITIVE_DATA_FILE_RE =
  /(^|[._-])(secret|secrets|credential|credentials|token|tokens)([._-].*)?\.(json|ya?ml)$/;

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const GITHUB_TOKEN_RE = /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g;
const URL_CREDENTIAL_RE =
  /\b(https?|postgres(?:ql)?|redis|mongodb(?:\+srv)?):\/\/([^:\s/@]+):([^@\s/]+)@/gi;
const BEARER_TOKEN_RE = /Bearer\s+([A-Za-z0-9._~+/-]+=*)/gi;
const GOOGLE_OAUTH_RE = /ya29\.[A-Za-z0-9._-]+/g;
const GOOGLE_API_KEY_RE = /AIza[0-9A-Za-z_-]{20,}/g;
const SK_API_KEY_RE = /sk-[A-Za-z0-9_-]{16,}/g;
const INLINE_SECRET_RE =
  /\b(token|secret|api[_-]?key|password|authorization)\b(\s*[:=]\s*)(["']?)([^\s,;'"`]+)\3/gi;
const SENSITIVE_OBJECT_KEY_RE =
  /^(token|secret|api[_-]?key|password|authorization|private[_-]?key|access[_-]?token|refresh[_-]?token)$/i;

function isPlaceholderSecretValue(rawVal: string): boolean {
  const trimmed = rawVal.trim();
  if (!trimmed) return true;
  if (/^\[REDACTED(?:_[A-Z0-9_]+)?\]$/i.test(trimmed)) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  if (/^\$\{[^}]+\}$/.test(trimmed)) return true;
  if (/^process\.env\./i.test(trimmed)) return true;
  if (/^(YOUR_[A-Z0-9_]+|CHANGE_ME)$/i.test(trimmed)) return true;
  if (/^(example|dummy|placeholder)$/i.test(trimmed)) return true;
  return false;
}

function getPathModule(
  platform: NodeJS.Platform = process.platform,
): typeof path.posix | typeof path.win32 {
  return platform === 'win32' ? path.win32 : path.posix;
}

function normalizeForCompare(p: string, platform: NodeJS.Platform): string {
  const pathMod = getPathModule(platform);
  const resolved = pathMod.resolve(p);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Checks whether a path points to a sensitive env, key, or credential file.
 * Explicitly allows safe templates (`*.env.example`, `*.env.sample`, `*.env.template`).
 * Blocks `.env`, `.env.*`, and ALL `*.env` files (such as `the-core.env`, `prod.env`).
 */
export function isSensitivePath(targetPath: string): boolean {
  const normalized = targetPath.trim().replace(/\\/g, '/');
  if (!normalized) {
    return false;
  }
  const base = path.posix.basename(normalized).toLowerCase();
  if (!base) {
    return false;
  }

  if (SAFE_ENV_TEMPLATE_RE.test(base)) {
    return false;
  }

  if (base === '.env' || base.startsWith('.env.') || base.endsWith('.env')) {
    return true;
  }

  if (SENSITIVE_KEY_EXT_RE.test(base) || SENSITIVE_SSH_KEY_RE.test(base)) {
    return true;
  }

  if (
    SENSITIVE_DATA_FILE_RE.test(base) ||
    base === 'google_accounts.json' ||
    base.endsWith('.pbtxt')
  ) {
    return true;
  }

  return false;
}

/**
 * Fail-closed guard preventing writes/overwrites to `.env`, `.env.*`, `*.env`, or key files.
 */
export function assertNotSensitiveWrite(targetPaths: readonly string[]): void {
  for (const p of targetPaths) {
    if (isSensitivePath(p)) {
      throw new SafetyError(`Write to sensitive path blocked: ${p}`);
    }
  }
}

export interface PathWithinRootOptions {
  platform?: NodeJS.Platform;
  resolveSymlinks?: boolean;
  allowSameDir?: boolean;
}

/**
 * Ensures `targetPath` resolves strictly inside `rootDir` (optional symlink check).
 */
export function assertPathWithinRoot(
  rootDir: string,
  targetPath: string,
  opts?: PathWithinRootOptions,
): string {
  const platform = opts?.platform ?? process.platform;
  const pathMod = getPathModule(platform);
  const resolvedRoot = pathMod.resolve(rootDir);
  const resolvedTarget = pathMod.resolve(rootDir, targetPath);

  const rel = pathMod.relative(
    normalizeForCompare(resolvedRoot, platform),
    normalizeForCompare(resolvedTarget, platform),
  );

  const sameDir = rel === '';
  const escaped = rel.startsWith('..') || pathMod.isAbsolute(rel);
  if (escaped || (sameDir && !opts?.allowSameDir)) {
    throw new SafetyError(`Path escapes allowed root "${resolvedRoot}": ${targetPath}`);
  }

  if (opts?.resolveSymlinks && fs.existsSync(resolvedRoot) && fs.existsSync(resolvedTarget)) {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRel = pathMod.relative(
      normalizeForCompare(realRoot, platform),
      normalizeForCompare(realTarget, platform),
    );
    const realSame = realRel === '';
    const realEscaped = realRel.startsWith('..') || pathMod.isAbsolute(realRel);
    if (realEscaped || (realSame && !opts?.allowSameDir)) {
      throw new SafetyError(`Symlink escapes allowed root "${realRoot}": ${targetPath}`);
    }
    return realTarget;
  }

  return resolvedTarget;
}

/**
 * Detects potential secret leaks without returning the secret values themselves.
 */
export function detectSecretPatterns(text: string): string[] {
  if (!text) return [];
  const matched = new Set<string>();

  if (new RegExp(PEM_PRIVATE_KEY_RE.source, 'g').test(text)) {
    matched.add('pem_private_key');
  }
  if (new RegExp(GITHUB_TOKEN_RE.source, 'g').test(text)) {
    matched.add('github_token');
  }
  if (new RegExp(GOOGLE_OAUTH_RE.source, 'g').test(text)) {
    matched.add('google_oauth');
  }
  if (new RegExp(GOOGLE_API_KEY_RE.source, 'g').test(text)) {
    matched.add('google_api_key');
  }
  if (new RegExp(SK_API_KEY_RE.source, 'g').test(text)) {
    matched.add('sk_api_key');
  }

  for (const m of text.matchAll(new RegExp(BEARER_TOKEN_RE.source, 'gi'))) {
    const val = m[1] ?? '';
    if (!isPlaceholderSecretValue(val)) {
      matched.add('bearer_token');
      break;
    }
  }

  for (const m of text.matchAll(new RegExp(URL_CREDENTIAL_RE.source, 'gi'))) {
    const pass = m[3] ?? '';
    if (!isPlaceholderSecretValue(pass)) {
      matched.add('url_credentials');
      break;
    }
  }

  for (const m of text.matchAll(new RegExp(INLINE_SECRET_RE.source, 'gi'))) {
    const val = m[4] ?? '';
    if (val.length >= 8 && !isPlaceholderSecretValue(val)) {
      matched.add('inline_secret');
      break;
    }
  }

  return [...matched];
}

/**
 * Throws SafetyError if any secret pattern is detected in `text` (never echoes the secret).
 */
export function assertNoSecretLeak(text: string, contextLabel = 'content'): void {
  const matches = detectSecretPatterns(text);
  if (matches.length > 0) {
    throw new SafetyError(
      `Potential secret leak blocked in ${contextLabel} (matched: ${matches.join(', ')})`,
    );
  }
}

/**
 * Scrubs known credential/token formats from log lines and diagnostic output.
 */
export function redactSensitiveText(text: string): string {
  if (!text) return text;
  return text
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(GITHUB_TOKEN_RE, '[REDACTED_GH_TOKEN]')
    .replace(URL_CREDENTIAL_RE, '$1://$2:[REDACTED]@')
    .replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]')
    .replace(GOOGLE_OAUTH_RE, '[REDACTED_OAUTH]')
    .replace(GOOGLE_API_KEY_RE, '[REDACTED_API_KEY]')
    .replace(SK_API_KEY_RE, '[REDACTED_API_KEY]')
    .replace(INLINE_SECRET_RE, (_m, key: string, sep: string, quote: string) =>
      `${key}${sep}${quote}[REDACTED]${quote}`,
    );
}

/**
 * Replaces occurrences of the user's home directory path (raw Windows `\`,
 * JSON-escaped `\\`, or POSIX `/`) with the opaque `<USER_HOME>` token.
 */
export function redactHomePath(text: string, homeDir: string = os.homedir()): string {
  if (!text) return text;
  const trimmed = homeDir.trim().replace(/[\\/]+$/, '');
  if (!trimmed || trimmed === '/' || /^[a-z]:$/i.test(trimmed)) {
    return text;
  }

  const isWinDrive = /^[a-z]:/i.test(trimmed);
  const rawSegments = trimmed.split(/[\\/]+/).filter(Boolean);
  if (rawSegments.length === 0) {
    return text;
  }

  const escapeRe = (seg: string): string => seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const joined = rawSegments.map(escapeRe).join('[\\\\/]{1,2}');
  const body = isWinDrive ? joined : `[\\\\/]{1,2}${joined}`;
  const prefix = isWinDrive ? '(?<![A-Za-z0-9_])' : '(?<![A-Za-z0-9_.-])';
  const suffix = '(?=$|[\\\\/:"\'\\s,)}\\]])';
  const re = new RegExp(`${prefix}${body}${suffix}`, isWinDrive ? 'gi' : 'g');
  return text.replace(re, USER_HOME_TOKEN);
}

/**
 * Scrubs both credentials/tokens and user home directory paths from diagnostic text.
 */
export function redactDiagnosticText(text: string, homeDir?: string): string {
  if (!text) return text;
  return redactHomePath(redactSensitiveText(text), homeDir);
}

function applyHomeRedactionDeep(
  value: unknown,
  homeDir: string | undefined,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') {
    return redactHomePath(value, homeDir);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => applyHomeRedactionDeep(item, homeDir, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = applyHomeRedactionDeep(v, homeDir, seen);
  }
  return out;
}

/**
 * Recursively redacts secrets, sensitive keys, and user home directory paths
 * inside arbitrary diagnostic payloads.
 */
export function redactDiagnosticUnknown(value: unknown, homeDir?: string): unknown {
  const scrubbed = redactUnknown(value);
  return applyHomeRedactionDeep(scrubbed, homeDir, new WeakSet<object>());
}

/**
 * Recursively redacts strings and sensitive-key values inside arbitrary data structures.
 */
export function redactUnknown(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return redactSensitiveText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_OBJECT_KEY_RE.test(k) && typeof v === 'string' && !isPlaceholderSecretValue(v)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactUnknown(v, seen);
    }
  }
  return out;
}
