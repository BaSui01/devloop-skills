import type { GoalFeatureVector } from "./evolver-core.js";

// Immutable independent evaluator for meta-evolution candidates.
// Candidates CANNOT modify this scoring logic or its fixed cost coefficient.
export const FIXED_COST_WEIGHT = 0.05;

export function evaluateGoalSelectionUtility(
  samples: GoalFeatureVector[],
  selectTopFn: (goals: GoalFeatureVector[]) => GoalFeatureVector[]
): number {
  if (!samples.length) return 0;
  const selected = selectTopFn(samples);
  let score = 0;
  for (const s of selected) {
    if (s.outcome === "stable") {
      score += 2.0 - s.estimatedCost * FIXED_COST_WEIGHT;
    } else if (s.outcome === "rolled-back") {
      score -= 3.0;
    } else if (s.outcome === "rejected") {
      score -= 0.75;
    }
  }
  return Number(score.toFixed(6));
}
