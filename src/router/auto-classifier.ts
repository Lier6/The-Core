import type { TierName } from '../config/index.ts';

export type AutoRouteDimensionKey =
  | 'reasoningMarkers'
  | 'codePresence'
  | 'multiStepPatterns'
  | 'technicalTerms'
  | 'tokenCount'
  | 'agenticTask'
  | 'constraintCount'
  | 'questionComplexity'
  | 'domainSpecificity'
  | 'imperativeVerbs'
  | 'outputFormat'
  | 'referenceComplexity'
  | 'negationComplexity'
  | 'creativeMarkers'
  | 'simpleIndicators';

export type AutoRouteTaskKind =
  | 'simple_qa'
  | 'code_edit'
  | 'code_agent'
  | 'reasoning_arch';

export interface AutoRouteClassification {
  recommendedTier: TierName;
  confidence: number;
  score: number;
  taskKind: AutoRouteTaskKind;
  dimensions: Record<AutoRouteDimensionKey, number>;
  signals: string[];
  reason: string;
}

const DIMENSION_WEIGHTS: Record<AutoRouteDimensionKey, number> = {
  reasoningMarkers: 0.18,
  codePresence: 0.15,
  multiStepPatterns: 0.12,
  technicalTerms: 0.10,
  tokenCount: 0.08,
  agenticTask: 0.07,
  constraintCount: 0.05,
  questionComplexity: 0.05,
  domainSpecificity: 0.05,
  imperativeVerbs: 0.04,
  outputFormat: 0.03,
  referenceComplexity: 0.03,
  negationComplexity: 0.02,
  creativeMarkers: 0.02,
  simpleIndicators: -0.14,
};

const TIER_THRESHOLDS = {
  fastMax: 0.16,
  lowMax: 0.34,
  mediumMax: 0.58,
} as const;

const REASONING_PATTERNS: readonly RegExp[] = [
  /\bprove\b/i,
  /\btheorem\b/i,
  /\barchitecture\b/i,
  /\barchitectural\b/i,
  /\btrade-?offs?\b/i,
  /\bdesign\b/i,
  /\broot cause\b/i,
  /\baudit\b/i,
  /\bsecurity\b/i,
  /\bmigration\b/i,
  /\bdistributed\b/i,
  /\bconcurrency\b/i,
  /\brace condition\b/i,
  /\bfail-closed\b/i,
  /kiến trúc/i,
  /thiết kế/i,
  /bảo mật/i,
  /phân tích sâu/i,
  /tái cấu trúc/i,
  /đánh đổi/i,
  /nguyên nhân gốc/i,
  /chốt quyết định/i,
  /xung đột/i,
  /sai sót/i,
  /khắc phục/i,
  /chẩn đoán/i,
  /\bdiagnos(?:e|is)\b/i,
];

const CODE_PATTERNS: readonly RegExp[] = [
  /```/,
  /\bfunction\b/i,
  /\basync\b/i,
  /\bawait\b/i,
  /\bimport\b/i,
  /\bexport\b/i,
  /\bclass\b/i,
  /\binterface\b/i,
  /\bSELECT\s+/i,
  /\bCREATE\s+TABLE\b/i,
  /\bgit\s+[a-z-]+/i,
  /\bnpm\s+[a-z-]+/i,
  /\bnode\s+/i,
  /\bdocker\b/i,
  /\bsystemd\b/i,
  /\.(?:ts|js|mjs|cjs|py|sql|json|md|ya?ml|sh)\b/i,
];

const MULTI_STEP_PATTERNS: readonly RegExp[] = [
  /\bstep\s*\d+\b/i,
  /\bphase\s*\d+\b/i,
  /chặng\s*\d+/i,
  /bước\s*\d+/i,
  /\bfirst\b[\s\S]{0,120}\bthen\b/i,
  /sau đó/i,
  /tiếp theo/i,
  /các bước/i,
  /từng bước/i,
  /step[- ]by[- ]step/i,
  /lập kế hoạch/i,
  /kế hoạch chi tiết/i,
  /\bdetailed\s+plan\b/i,
];

const TECHNICAL_PATTERNS: readonly RegExp[] = [
  /\bsqlite\b/i,
  /\bfts5\b/i,
  /\bwal\b/i,
  /\bwebsocket\b/i,
  /\boauth\b/i,
  /\bjwt\b/i,
  /\bcircuit[- ]breaker\b/i,
  /\bschema\b/i,
  /\bindex\b/i,
  /\bregex\b/i,
  /\bsymlink\b/i,
  /\bsandbox\b/i,
  /\bwebhook\b/i,
  /\bcron\b/i,
  /\bdaemon\b/i,
  /\brouter\b/i,
  /\bworktree\b/i,
  /\bdeploy\b/i,
  /\bpipeline\b/i,
  /\bapi\b/i,
  /\bdatabase\b/i,
  /\bbackend\b/i,
  /\bfrontend\b/i,
  /\bdiscord\b/i,
  /\bquota\b/i,
  /\busage\b/i,
  /\blimit\b/i,
  /\badapter\b/i,
  /\bqueue\b/i,
  /\bservice\b/i,
  /\bserver\b/i,
  /\bcli\b/i,
  /\bcommand\b/i,
  /\bendpoint\b/i,
  /\bconfig\b/i,
  /\bcooldown\b/i,
  /\bpreflight\b/i,
  /\btypecheck\b/i,
  /\btypescript\b/i,
];

const AGENTIC_PATTERNS: readonly RegExp[] = [
  /\bacross repos?\b/i,
  /liên[- ]repo/i,
  /\bend-to-end\b/i,
  /\bimplement\b/i,
  /triển khai/i,
  /\brefactor\b/i,
  /\bdebug\b/i,
  /\bfix bug\b/i,
  /\bwrite tests?\b/i,
  /viết test/i,
  /\bverify\b/i,
  /kiểm chứng/i,
  /\bdeploy\b/i,
  /\bsync\b/i,
  /sửa lỗi/i,
  /kiểm tra/i,
  /phân tích/i,
  /khắc phục/i,
  /tối ưu/i,
  /\baudit\b/i,
  /\breview\b/i,
  /\bfix\b/i,
  /\btest\b/i,
  /tính năng/i,
  /chức năng/i,
  /\/[a-z][a-z0-9_-]{1,24}\b/i,
];

const IMAGE_ATTACHMENT_RE = /hình ảnh đính kèm|ảnh đính kèm|\[attached images?\]|attached image/i;

const CONSTRAINT_PATTERNS: readonly RegExp[] = [
  /\bmust\b/i,
  /\bnever\b/i,
  /\bat least\b/i,
  /\bat most\b/i,
  /\b(?:zero|0)-dep(?:endency|endencies)?\b/i,
  /bắt buộc/i,
  /không được/i,
  /tuyệt đối/i,
  /tối đa/i,
  /tối thiểu/i,
  /\bfail-closed\b/i,
];

const QUESTION_COMPLEXITY_PATTERNS: readonly RegExp[] = [
  /\bcompare\b/i,
  /so sánh/i,
  /\bvs\.?\b/i,
  /tại sao/i,
  /như thế nào/i,
  /\bpros and cons\b/i,
  /ưu nhược điểm/i,
];

const DOMAIN_SPECIFIC_PATTERNS: readonly RegExp[] = [
  /\bcryptograph(?:y|ic)\b/i,
  /\bprompt injection\b/i,
  /\bxss\b/i,
  /\bcsrf\b/i,
  /\bsql injection\b/i,
  /\bapparmor\b/i,
  /\brbac\b/i,
  /\bcopyleft\b/i,
  /\bgpl\b/i,
  /\bbm25\b/i,
  /\bndjson\b/i,
  /\bjson-rpc\b/i,
];

const IMPERATIVE_PATTERNS: readonly RegExp[] = [
  /\bcreate\b/i,
  /\bbuild\b/i,
  /\bupdate\b/i,
  /\bmigrate\b/i,
  /\badd\b/i,
  /\bremove\b/i,
  /\bpatch\b/i,
  /tạo/i,
  /thêm/i,
  /sửa/i,
  /xóa/i,
  /cập nhật/i,
  /chuyển đổi/i,
  /tích hợp/i,
];

const OUTPUT_FORMAT_PATTERNS: readonly RegExp[] = [
  /\bjson\b/i,
  /\bya?ml\b/i,
  /\btable\b/i,
  /bảng/i,
  /\bmarkdown\b/i,
  /\bdiff\b/i,
  /\bschema\b/i,
  /\bchecklist\b/i,
  /\bcsv\b/i,
];

const NEGATION_PATTERNS: readonly RegExp[] = [
  /\bexcept\b/i,
  /\bwithout\b/i,
  /\binstead of\b/i,
  /\bdo not\b/i,
  /\bdon't\b/i,
  /trừ khi/i,
  /không dùng/i,
  /thay vì/i,
  /loại bỏ/i,
  /tránh/i,
];

const CREATIVE_PATTERNS: readonly RegExp[] = [
  /\bdraft\b/i,
  /\bpropose\b/i,
  /\bbrainstorm\b/i,
  /\broadmap\b/i,
  /lộ trình/i,
  /đề xuất/i,
  /viết tài liệu/i,
  /\bspec\b/i,
  /kế hoạch/i,
  /\bplan\b/i,
];

const SIMPLE_PATTERNS: readonly RegExp[] = [
  /\bhello\b/i,
  /\bhi\b/i,
  /\bchào\b/i,
  /xin chào/i,
  /^ok\b/i,
  /\bthanks?\b/i,
  /cảm ơn/i,
  /\bstatus\b/i,
  /tóm tắt ngắn/i,
  /\bfix typo\b/i,
  /sửa lỗi chính tả/i,
  /\bwhat is\b/i,
  /là gì/i,
  /\bcheck git\b/i,
  /\bping\b/i,
];

const PATH_REF_RE = /(?:^|[\s"'`(])(?:src|tests|bin|config|data|deploy)\/[\w./-]+/gi;
const BACKTICK_ID_RE = /`[^`\n]{1,64}`/g;
const NUMBERED_LIST_LINE_RE = /^\s*\d+[.)]\s+\S/gm;
const BULLET_LIST_LINE_RE = /^\s*[-*]\s+\S/gm;

function countPatternHits(text: string, patterns: readonly RegExp[]): number {
  let count = 0;
  for (const re of patterns) {
    if (re.test(text)) count++;
  }
  return count;
}

function ratioScore(hits: number, fullAt: number): number {
  if (hits <= 0) return 0;
  return Math.min(1, Number((hits / fullAt).toFixed(4)));
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function scoreTokenCount(charLen: number): number {
  const approxTokens = Math.ceil(charLen / 4);
  if (approxTokens < 25) return 0;
  if (approxTokens <= 80) return 0.25;
  if (approxTokens <= 250) return 0.55;
  if (approxTokens <= 700) return 0.8;
  return 1;
}

function computeConfidence(score: number, tier: TierName, floorBumped: boolean, simpleCapped: boolean): number {
  if (floorBumped || simpleCapped) {
    return 0.9;
  }
  let minDistance: number;
  if (tier === 'fast') {
    minDistance = TIER_THRESHOLDS.fastMax - score;
  } else if (tier === 'low') {
    minDistance = Math.min(score - TIER_THRESHOLDS.fastMax, TIER_THRESHOLDS.lowMax - score);
  } else if (tier === 'medium') {
    minDistance = Math.min(score - TIER_THRESHOLDS.lowMax, TIER_THRESHOLDS.mediumMax - score);
  } else {
    minDistance = score - TIER_THRESHOLDS.mediumMax;
  }
  const normalized = clamp(minDistance / 0.18, 0, 1);
  return round(0.55 + normalized * 0.43, 3);
}

/**
 * Pure offline 15-dimension heuristic classifier (ClawRouter-style, zero dependencies, EN + VI).
 * Security invariant: never echoes raw prompt text inside signals or reason.
 */
export function classifyPromptForTier(prompt: string): AutoRouteClassification {
  const normalized = prompt.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  const lower = normalized.toLowerCase();

  const reasoningHitCount = countPatternHits(lower, REASONING_PATTERNS);
  const codeHitCount = countPatternHits(normalized, CODE_PATTERNS);
  const multiStepHitCount = countPatternHits(lower, MULTI_STEP_PATTERNS);
  const numberedLineCount = (normalized.match(NUMBERED_LIST_LINE_RE) ?? []).length;
  const bulletLineCount = (normalized.match(BULLET_LIST_LINE_RE) ?? []).length;
  const effectiveMultiStepHits =
    multiStepHitCount + (numberedLineCount >= 2 ? 2 : 0) + (bulletLineCount >= 3 ? 1 : 0);

  const technicalHitCount = countPatternHits(lower, TECHNICAL_PATTERNS);
  const agenticHitCount = countPatternHits(lower, AGENTIC_PATTERNS);
  const constraintHitCount = countPatternHits(lower, CONSTRAINT_PATTERNS);
  const questionMarkCount = (normalized.match(/\?/g) ?? []).length;
  const questionHitCount =
    countPatternHits(lower, QUESTION_COMPLEXITY_PATTERNS) + (questionMarkCount >= 2 ? 1 : 0);
  const domainHitCount = countPatternHits(lower, DOMAIN_SPECIFIC_PATTERNS);
  const imperativeHitCount = countPatternHits(lower, IMPERATIVE_PATTERNS);
  const outputFormatHitCount = countPatternHits(lower, OUTPUT_FORMAT_PATTERNS);

  const pathRefCount = (normalized.match(PATH_REF_RE) ?? []).length;
  const backtickCount = (normalized.match(BACKTICK_ID_RE) ?? []).length;
  const refHits = pathRefCount + backtickCount;

  const negationHitCount = countPatternHits(lower, NEGATION_PATTERNS);
  const creativeHitCount = countPatternHits(lower, CREATIVE_PATTERNS);
  const simpleHitCount = countPatternHits(lower, SIMPLE_PATTERNS);

  const dimensions: Record<AutoRouteDimensionKey, number> = {
    reasoningMarkers: ratioScore(reasoningHitCount, 2),
    codePresence: ratioScore(codeHitCount, 2),
    multiStepPatterns: ratioScore(effectiveMultiStepHits, 2),
    technicalTerms: ratioScore(technicalHitCount, 3),
    tokenCount: scoreTokenCount(normalized.length),
    agenticTask: ratioScore(agenticHitCount, 2),
    constraintCount: ratioScore(constraintHitCount, 2),
    questionComplexity: ratioScore(questionHitCount, 2),
    domainSpecificity: ratioScore(domainHitCount, 2),
    imperativeVerbs: ratioScore(imperativeHitCount, 2),
    outputFormat: ratioScore(outputFormatHitCount, 2),
    referenceComplexity: refHits >= 4 ? 1 : refHits >= 2 ? 0.6 : refHits === 1 ? 0.25 : 0,
    negationComplexity: ratioScore(negationHitCount, 2),
    creativeMarkers: ratioScore(creativeHitCount, 2),
    simpleIndicators:
      codeHitCount === 0 &&
      agenticHitCount === 0 &&
      reasoningHitCount === 0 &&
      technicalHitCount === 0 &&
      effectiveMultiStepHits === 0
        ? ratioScore(simpleHitCount, 1)
        : 0,
  };

  let weightedSum = 0;
  const signals: string[] = [];
  for (const key of Object.keys(DIMENSION_WEIGHTS) as AutoRouteDimensionKey[]) {
    const dimScore = dimensions[key];
    weightedSum += dimScore * DIMENSION_WEIGHTS[key];
    if (dimScore > 0) {
      signals.push(`${key}:${round(dimScore, 2)}`);
    }
  }

  const score = round(clamp(weightedSum, 0, 1), 4);

  let recommendedTier: TierName;
  if (score < TIER_THRESHOLDS.fastMax) {
    recommendedTier = 'fast';
  } else if (score < TIER_THRESHOLDS.lowMax) {
    recommendedTier = 'low';
  } else if (score < TIER_THRESHOLDS.mediumMax) {
    recommendedTier = 'medium';
  } else {
    recommendedTier = 'high';
  }

  let floorBumped = false;
  if (
    reasoningHitCount >= 2 ||
    (reasoningHitCount >= 1 &&
      (dimensions.agenticTask >= 0.5 ||
        dimensions.domainSpecificity >= 0.5 ||
        dimensions.multiStepPatterns >= 0.5))
  ) {
    recommendedTier = 'high';
    floorBumped = true;
    signals.push('floor:reasoning_markers');
  }

  if (
    !floorBumped &&
    (recommendedTier === 'fast' || recommendedTier === 'low') &&
    ((agenticHitCount >= 1 &&
      (codeHitCount >= 1 || technicalHitCount >= 2 || effectiveMultiStepHits >= 1 || refHits >= 2)) ||
      (codeHitCount >= 2 && imperativeHitCount >= 1) ||
      (effectiveMultiStepHits >= 1 && (codeHitCount >= 1 || technicalHitCount >= 1)))
  ) {
    recommendedTier = 'medium';
    floorBumped = true;
    signals.push('floor:code_implementation');
  }

  if (!floorBumped && (recommendedTier === 'fast' || recommendedTier === 'low') && effectiveMultiStepHits >= 2 && (imperativeHitCount >= 1 || creativeHitCount >= 1)) {
    recommendedTier = 'medium';
    floorBumped = true;
    signals.push('floor:detailed_plan');
  }

  if (!floorBumped && recommendedTier === 'fast' && IMAGE_ATTACHMENT_RE.test(lower)) {
    recommendedTier = 'low';
    floorBumped = true;
    signals.push('floor:image_attachment');
  }

  let simpleCapped = false;
  if (
    !floorBumped &&
    normalized.length <= 45 &&
    dimensions.simpleIndicators > 0 &&
    reasoningHitCount === 0 &&
    dimensions.codePresence === 0
  ) {
    recommendedTier = 'fast';
    simpleCapped = true;
    signals.push('cap:short_simple');
  }

  let taskKind: AutoRouteTaskKind;
  if (recommendedTier === 'high' || reasoningHitCount >= 2 || dimensions.domainSpecificity >= 0.5) {
    taskKind = 'reasoning_arch';
  } else if (dimensions.agenticTask >= 0.5 && (dimensions.codePresence > 0 || dimensions.multiStepPatterns > 0)) {
    taskKind = 'code_agent';
  } else if (dimensions.codePresence > 0 || dimensions.technicalTerms >= 0.34) {
    taskKind = 'code_edit';
  } else {
    taskKind = 'simple_qa';
  }

  const confidence = computeConfidence(score, recommendedTier, floorBumped, simpleCapped);
  const topDims = (Object.keys(dimensions) as AutoRouteDimensionKey[])
    .filter((k) => k !== 'simpleIndicators' && dimensions[k] > 0)
    .sort((a, b) => dimensions[b] * DIMENSION_WEIGHTS[b] - dimensions[a] * DIMENSION_WEIGHTS[a])
    .slice(0, 3);

  const reasonParts = [
    `tier=${recommendedTier}`,
    `kind=${taskKind}`,
    `score=${score}`,
    `dims=${topDims.length > 0 ? topDims.join(',') : 'none'}`,
  ];
  if (floorBumped) {
    if (signals.includes('floor:reasoning_markers')) {
      reasonParts.push('rule=floor:reasoning_markers');
    } else if (signals.includes('floor:code_implementation')) {
      reasonParts.push('rule=floor:code_implementation');
    } else if (signals.includes('floor:detailed_plan')) {
      reasonParts.push('rule=floor:detailed_plan');
    } else if (signals.includes('floor:image_attachment')) {
      reasonParts.push('rule=floor:image_attachment');
    }
  }
  if (simpleCapped) reasonParts.push('rule=cap:short_simple');

  return {
    recommendedTier,
    confidence,
    score,
    taskKind,
    dimensions,
    signals,
    reason: reasonParts.join(' '),
  };
}
