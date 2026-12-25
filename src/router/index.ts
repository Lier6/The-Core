export {
  classifyPromptForTier,
  type AutoRouteCategory,
  type AutoRouteClassification,
  type AutoRouteDimensionKey,
  type AutoRouteLoadLevel,
  type AutoRouteTaskKind,
} from './auto-classifier.ts';
export {
  planLoadDecomposition,
  type LoadDecompositionPhase,
  type LoadDecompositionPlan,
  type LoadDecompositionStrategy,
  type LoadPhaseMode,
  type LoadPhaseRole,
} from './load-splitter.ts';
export {
  DynamicRouter,
  RouterExhaustedError,
  type DynamicRouterOptions,
  type RouteDecision,
  type RouteFallbackCandidate,
  type RouterStatusSnapshot,
  type RouteRequest,
} from './router.ts';
