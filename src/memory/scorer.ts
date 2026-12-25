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
