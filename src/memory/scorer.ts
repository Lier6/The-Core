export interface ImportanceInput {
  title: string;
  content: string;
  tags?: readonly string[];
  verified?: boolean;
  explicitScore?: number;
}

export interface ImportanceResult {
  score: number;
  factors: Record<string, number>;
}

const STRUCTURE_SIGNAL_RE =
  /(root\s*cause|fix\s*pattern|fix:|verify|verified|solution|workaround|```|^\s*[-*]\s+)/im;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Computes a deterministic importance score in [0, 1] before persisting a memory entry.
 */
export function scoreImportance(input: ImportanceInput): ImportanceResult {
  if (input.explicitScore !== undefined) {
    if (typeof input.explicitScore !== 'number' || !Number.isFinite(input.explicitScore)) {
      throw new Error('explicitScore must be a finite number.');
    }
    const clamped = round3(clamp01(input.explicitScore));
    return {
      score: clamped,
      factors: { explicit: clamped },
    };
  }

  const trimmedTitle = input.title.trim();
  const trimmedContent = input.content.trim();
  const totalLen = trimmedTitle.length + trimmedContent.length;

  const verifiedFactor = input.verified ? 0.3 : 0;

  let structureFactor = 0;
  if (STRUCTURE_SIGNAL_RE.test(trimmedContent)) {
    structureFactor += 0.2;
  }
  const lineCount = trimmedContent ? trimmedContent.split(/\r?\n/).length : 0;
  if (lineCount >= 2) {
    structureFactor += 0.1;
  }
  structureFactor = Math.min(0.3, structureFactor);

  let lengthFactor = 0;
  if (trimmedContent.length >= 20 && totalLen >= 40) {
    if (trimmedContent.length >= 80 && trimmedContent.length <= 2000) {
      lengthFactor = 0.25;
    } else if (trimmedContent.length > 2000) {
      lengthFactor = 0.2;
    } else {
      lengthFactor = 0.12;
    }
  } else if (trimmedContent.length >= 10) {
    lengthFactor = 0.05;
  }

  const cleanTags = (input.tags ?? [])
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  const tagFactor = cleanTags.length >= 2 ? 0.15 : cleanTags.length === 1 ? 0.08 : 0;

  const total = round3(clamp01(verifiedFactor + structureFactor + lengthFactor + tagFactor));
  return {
    score: total,
    factors: {
      verified: round3(verifiedFactor),
      structure: round3(structureFactor),
      length: round3(lengthFactor),
      tags: round3(tagFactor),
    },
  };
}

export const DEFAULT_DECAY_HALF_LIFE_DAYS = 90;
export const DEFAULT_DECAY_FLOOR = 0.35;
export const MAX_REINFORCEMENT_BONUS = 0.25;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Computes exponential temporal decay in [floor, 1] from an entry's updatedAt timestamp.
 */
export function computeTemporalDecayMultiplier(
  updatedAt: string,
  nowMs = Date.now(),
  halfLifeDays = DEFAULT_DECAY_HALF_LIFE_DAYS,
  floor = DEFAULT_DECAY_FLOOR,
): number {
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs) || !Number.isFinite(nowMs) || halfLifeDays <= 0) {
    return 1;
  }
  const ageDays = (nowMs - updatedMs) / MS_PER_DAY;
  if (ageDays <= 0) {
    return 1;
  }
  const clampedFloor = clamp01(floor);
  return round3(Math.max(clampedFloor, Math.pow(0.5, ageDays / halfLifeDays)));
}

export interface EffectiveMemoryScoreResult {
  effectiveScore: number;
  decayMultiplier: number;
  reinforcementBonus: number;
}

/**
 * Combines base importance with temporal decay and logarithmic reinforcement bonus.
 */
export function computeEffectiveMemoryScore(
  input: {
    importance: number;
    updatedAt: string;
    reinforceCount?: number;
    verified?: boolean;
    locked?: boolean;
  },
  opts?: {
    nowMs?: number;
    halfLifeDays?: number;
    floor?: number;
  },
): EffectiveMemoryScoreResult {
  const decayMultiplier =
    input.locked === true
      ? 1
      : computeTemporalDecayMultiplier(
          input.updatedAt,
          opts?.nowMs ?? Date.now(),
          opts?.halfLifeDays ?? DEFAULT_DECAY_HALF_LIFE_DAYS,
          opts?.floor ?? DEFAULT_DECAY_FLOOR,
        );
  const count =
    typeof input.reinforceCount === 'number' && Number.isFinite(input.reinforceCount) && input.reinforceCount > 0
      ? Math.floor(input.reinforceCount)
      : 0;
  const reinforcementBonus = round3(Math.min(MAX_REINFORCEMENT_BONUS, Math.log1p(count) * 0.12));
  const baseImportance = clamp01(input.importance);
  const effectiveScore = round3(clamp01(baseImportance * decayMultiplier + reinforcementBonus));
  return {
    effectiveScore,
    decayMultiplier,
    reinforcementBonus,
  };
}
