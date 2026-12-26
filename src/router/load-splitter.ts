import type { TierName } from '../config/index.ts';
import {
  classifyPromptForTier,
  type AutoRouteCategory,
  type AutoRouteClassification,
  type AutoRouteLoadLevel,
  type WorkloadRole,
} from './auto-classifier.ts';

export type LoadDecompositionStrategy =
  | 'single_pass'
  | 'plan_then_implement'
  | 'recon_plan_implement';

export type LoadPhaseRole = 'scout' | 'coordinator' | 'worker';
export type LoadPhaseMode = 'plan' | 'inherit';

export interface LoadDecompositionPhase {
  id: 'recon' | 'architect' | 'implement' | 'execute';
  role: LoadPhaseRole;
  tier: TierName;
  workloadRole?: WorkloadRole;
  preferredCapabilities?: string[];
  mode: LoadPhaseMode;
  escalateToTier?: TierName;
  budgetMaxChars?: number;
  goal: string;
}

export interface LoadDecompositionPlan {
  loadLevel: AutoRouteLoadLevel;
  category: AutoRouteCategory;
  recommendedTier: TierName;
  shouldDecompose: boolean;
  strategy: LoadDecompositionStrategy;
  coordinatorTier: TierName;
  workerTier: TierName;
  coordinatorCapabilities?: string[];
  workerCapabilities?: string[];
  escalateToTier?: TierName;
  phases: LoadDecompositionPhase[];
  quotaOptimizationNote: string;
}

const PURE_READ_ONLY_QUESTION_RE =
  /^(?:what|why|how|explain|compare|describe|giải thích|so sánh|tại sao|như thế nào)\b/i;

const MUTATION_INTENT_RE =
  /\b(?:implement|refactor|optimize|add|update|fix|upgrade|create|build|migrate|write tests?|patch)\b|triển khai|\btrien khai\b|tối ưu|\btoi uu\b|cập nhật|\bcap nhat\b|nâng cấp|\bnang cap\b|sửa lỗi|\bsua loi\b|viết test|\bviet test\b|tái cấu trúc|\btai cau truc\b|(?<!xem\s)(?<![\p{L}\p{N}_])thêm(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])sửa(?![\p{L}\p{N}_])/iu;

function nextHigherTier(tier: TierName): TierName | undefined {
  if (tier === 'fast') return 'low';
  if (tier === 'low') return 'medium';
  if (tier === 'medium') return 'high';
  return undefined;
}

/**
 * Pure offline Load Decomposition Planner (coordinator-worker tiered role splitting,
 * zero dependencies, 0 LLM tokens).
 *
 * Security invariant: never echoes raw prompt text or secrets in output fields.
 */
export function planLoadDecomposition(
  prompt: string,
  existingClassification?: AutoRouteClassification,
): LoadDecompositionPlan {
  const cls = existingClassification ?? classifyPromptForTier(prompt);
  const normalized = prompt.replace(/\r\n/g, '\n').trim();
  const hasMutationIntent =
    MUTATION_INTENT_RE.test(normalized) ||
    cls.dimensions.imperativeVerbs > 0 ||
    cls.taskKind === 'code_agent';
  const isPureQuestion =
    PURE_READ_ONLY_QUESTION_RE.test(normalized) &&
    cls.dimensions.imperativeVerbs === 0 &&
    cls.dimensions.agenticTask === 0;

  const isHeavyImplementation =
    cls.recommendedTier === 'high' &&
    hasMutationIntent &&
    !isPureQuestion &&
    (cls.dimensions.multiStepPatterns >= 0.5 ||
      cls.dimensions.scopeBreadth >= 0.5 ||
      cls.dimensions.codePresence > 0 ||
      cls.dimensions.agenticTask >= 0.5);

  const isBroadMultiRepo = cls.dimensions.scopeBreadth >= 0.5 && cls.dimensions.multiStepPatterns >= 0.5;

  if (!isHeavyImplementation) {
    const escalate = nextHigherTier(cls.recommendedTier);
    return {
      loadLevel: cls.loadLevel,
      category: cls.category,
      recommendedTier: cls.recommendedTier,
      shouldDecompose: false,
      strategy: 'single_pass',
      coordinatorTier: cls.recommendedTier,
      workerTier: cls.recommendedTier,
      ...(escalate ? { escalateToTier: escalate } : {}),
      phases: [
        {
          id: 'execute',
          role: 'worker',
          tier: cls.recommendedTier,
          workloadRole: cls.workloadRole,
          preferredCapabilities: [...cls.preferredCapabilities],
          mode: 'inherit',
          ...(escalate ? { escalateToTier: escalate } : {}),
          goal: 'Execute task directly on matched load tier; escalate one tier only on verification failure.',
        },
      ],
      quotaOptimizationNote: `Single-pass ${cls.recommendedTier} (${cls.loadLevel}, role=${cls.workloadRole}) avoids multi-turn overhead for \`${cls.category}\`.`,
    };
  }

  const workerTier: TierName =
    cls.dimensions.domainSpecificity >= 0.5 || cls.dimensions.scopeBreadth >= 0.5 ? 'medium' : 'low';
  const useSystemArchitect =
    isBroadMultiRepo ||
    cls.workloadRole === 'system_architect' ||
    cls.workloadRole === 'deep_audit';
  const coordinatorRole: WorkloadRole = useSystemArchitect ? 'system_architect' : 'deep_architect';
  const coordinatorCapabilities = useSystemArchitect
    ? ['system_architecture', 'deep_reasoning', 'architecture', 'reasoning']
    : ['architecture', 'agentic_coding', 'reasoning', 'code'];
  const workerRole: WorkloadRole = workerTier === 'medium' ? 'agentic_coding' : 'targeted_edit';
  const workerCapabilities = workerTier === 'medium' ? ['agentic_coding', 'code'] : ['code'];

  if (isBroadMultiRepo) {
    return {
      loadLevel: cls.loadLevel,
      category: cls.category,
      recommendedTier: cls.recommendedTier,
      shouldDecompose: true,
      strategy: 'recon_plan_implement',
      coordinatorTier: 'high',
      workerTier: 'medium',
      coordinatorCapabilities,
      workerCapabilities: ['agentic_coding', 'code'],
      escalateToTier: 'high',
      phases: [
        {
          id: 'recon',
          role: 'scout',
          tier: 'fast',
          workloadRole: 'fast_triage',
          preferredCapabilities: ['fast'],
          mode: 'plan',
          budgetMaxChars: 1600,
          goal: 'Fast read-only inventory of target files, interfaces, and test entrypoints across modules.',
        },
        {
          id: 'architect',
          role: 'coordinator',
          tier: 'high',
          workloadRole: 'system_architect',
          preferredCapabilities: coordinatorCapabilities,
          mode: 'plan',
          budgetMaxChars: 2400,
          goal: 'Synthesize surgical cross-module implementation blueprint, boundaries, and verification checks.',
        },
        {
          id: 'implement',
          role: 'worker',
          tier: 'medium',
          workloadRole: 'agentic_coding',
          preferredCapabilities: ['agentic_coding', 'code'],
          mode: 'inherit',
          escalateToTier: 'high',
          goal: 'Apply exact edits from blueprint and run verification suite; escalate to high only if verification fails.',
        },
      ],
      quotaOptimizationNote:
        'Splits NANG cross-module workload into fast recon + high blueprint + medium worker implementation (~50-65% heavy-tier quota saved).',
    };
  }

  return {
    loadLevel: cls.loadLevel,
    category: cls.category,
    recommendedTier: cls.recommendedTier,
    shouldDecompose: true,
    strategy: 'plan_then_implement',
    coordinatorTier: 'high',
    workerTier,
    coordinatorCapabilities,
    workerCapabilities,
    escalateToTier: 'high',
    phases: [
      {
        id: 'architect',
        role: 'coordinator',
        tier: 'high',
        workloadRole: coordinatorRole,
        preferredCapabilities: coordinatorCapabilities,
        mode: 'plan',
        budgetMaxChars: 2400,
        goal: 'Inspect target boundaries, resolve design trade-offs, and emit a concise surgical implementation blueprint.',
      },
      {
        id: 'implement',
        role: 'worker',
        tier: workerTier,
        workloadRole: workerRole,
        preferredCapabilities: workerCapabilities,
        mode: 'inherit',
        escalateToTier: 'high',
        goal: `Execute file edits and verification tests on ${workerTier} tier strictly from blueprint; escalate to high on test failure.`,
      },
    ],
    quotaOptimizationNote: `Coordinator-worker split: high tier (${coordinatorRole}) plans once read-only, ${workerTier} tier (${workerRole}) implements & verifies.`,
  };
}
