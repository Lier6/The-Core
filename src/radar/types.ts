export type RadarLang = 'vi' | 'en';

export interface RadarTopicProfile {
  id: string;
  label: string;
  topics: readonly string[];
  languages?: readonly string[];
  keywords?: readonly string[];
}

export interface RadarConfig {
  schemaVersion: number;
  source: 'github';
  apiBaseUrl: string;
  tokenEnvVar: string;
  windowDays: number;
  minStars: number;
  maxResults: number;
  fetchReadme: boolean;
  excludeArchived: boolean;
  excludeForks: boolean;
  excludeRepos: readonly string[];
  seenTtlDays: number;
  lang: RadarLang;
  profiles: readonly RadarTopicProfile[];
}

export interface RadarRepoRaw {
  full_name: string;
  html_url: string;
  description?: string | null;
  stargazers_count: number;
  forks_count?: number;
  open_issues_count?: number;
  language?: string | null;
  topics?: readonly string[];
  license?: { spdx_id?: string | null; name?: string | null } | null;
  pushed_at?: string | null;
  created_at?: string | null;
  archived?: boolean;
  fork?: boolean;
}

export interface RadarRepoSafetyReport {
  passed: boolean;
  injectionFlags: string[];
  secretFlags: string[];
  /**
   * The only finding is a plain `curl|wget https://... | sh` install line. `passed` stays false;
   * a caller may still show the repo with a warning.
   */
  installScriptOnly?: boolean;
  warnings: string[];
}

export interface RadarRepoItem {
  repoFullName: string;
  htmlUrl: string;
  description: string;
  stars: number;
  forks: number;
  language: string | null;
  license: string | null;
  topics: string[];
  pushedAt: string | null;
  matchedProfiles: string[];
  score: number;
  signals: string[];
  whyItMatters: string;
  learnings: string[];
  suggestedSkillSlug: string;
  fingerprint: string;
  safety: RadarRepoSafetyReport;
}

export interface RadarSeenEntry {
  seenAt: string;
  fingerprint: string;
}

export interface RadarSeenState {
  schemaVersion: 1;
  updatedAt: string;
  repos: Record<string, RadarSeenEntry>;
}

export interface RadarFetchResponseLike {
  ok: boolean;
  status: number;
  headers: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
}

export type RadarFetchLike = (
  url: string,
  init: {
    method: 'GET';
    headers: Record<string, string>;
    redirect: 'error';
    signal?: AbortSignal;
  },
) => Promise<RadarFetchResponseLike>;

export interface RadarScanOptions {
  rootDir: string;
  configPath?: string;
  topicIds?: readonly string[];
  windowDays?: number;
  limit?: number;
  minStars?: number;
  lang?: RadarLang;
  fetchReadme?: boolean;
  includeSeen?: boolean;
  dryRun?: boolean;
  noState?: boolean;
  fixturePath?: string;
  timeoutMs?: number;
  nowMs?: number;
  env?: Record<string, string | undefined>;
  fetchImpl?: RadarFetchLike;
}

export interface RadarScanResult {
  ok: true;
  readOnly: true;
  source: 'github' | 'fixture';
  scannedAt: string;
  configPath: string;
  windowDays: number;
  minStars: number;
  limit: number;
  lang: RadarLang;
  profilesScanned: string[];
  dryRun: boolean;
  stateUpdated: boolean;
  candidatesEvaluated: number;
  skippedSeenCount: number;
  skippedExcludedCount: number;
  items: RadarRepoItem[];
  warnings: string[];
}
