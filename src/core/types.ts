import { createRequire } from "node:module";

export const DEVLOOP_VERSION: string = createRequire(import.meta.url)("../../package.json").version;

export type QueueTaskStatus =
  | "pending"
  | "scheduled"
  | "leased"
  | "running"
  | "waiting"
  | "retrying"
  | "blocked"
  | "evaluating"
  | "observing"
  | "completed"
  | "failed"
  | "cancelled"
  | "dead-letter";

export type LegacyTaskPhase =
  | "awaiting-approval"
  | "working"
  | "diagnose"
  | "verified"
  | "completed"
  | "cancelled";

export type ExecutionMode = "manual" | "assisted" | "autonomous" | "continuous";

export type HostId =
  | "codex"
  | "antigravity"
  | "snow-cli"
  | "snow-app"
  | "devloop-cli"
  | "mcp"
  | "stdio"
  | "snow";

export type TrustLevel =
  | "host-verified"
  | "devloop-observed"
  | "inferred"
  | "unavailable";

export type TrustOrigin =
  | "user_goal"
  | "project_file"
  | "agent_output"
  | "historical_memory"
  | "external_tool"
  | "system_config"
  | "acceptance_gate";

export type EventType =
  | "session.started"
  | "session.ended"
  | "task.created"
  | "task.started"
  | "task.completed"
  | "task.failed"
  | "task.cancelled"
  | "agent.started"
  | "agent.completed"
  | "agent.blocked"
  | "agent.retried"
  | "tool.called"
  | "tool.succeeded"
  | "tool.failed"
  | "model.requested"
  | "model.responded"
  | "skill.recommended"
  | "skill.loaded"
  | "skill.used"
  | "memory.retrieved"
  | "memory.applied"
  | "memory.rejected"
  | "file.changed"
  | "check.started"
  | "check.passed"
  | "check.failed"
  | "user.corrected"
  | "user.rejected"
  | "user.accepted"
  | "regression.detected"
  | "evolution.started"
  | "evolution.completed"
  | "deployment.promoted"
  | "deployment.rolledback"
  | "runtime.checkpoint"
  | "runtime.recovered"
  | "budget.exhausted"
  | "budget.restored"
  | "policy.denied";

export interface DevLoopEvent {
  id: string;
  seq?: number;
  type: EventType;
  timestamp: string;
  projectId: string;
  taskId: string | null;
  sessionId: string | null;
  agentId: string | null;
  host: HostId | string;
  causationId: string | null;
  correlationId: string | null;
  trustLevel: TrustLevel;
  schemaVersion: number;
  dedupKey: string;
  payload: Record<string, unknown>;
}

export type MemoryType =
  | "project_experience"
  | "module_experience"
  | "business_rule"
  | "tech_decision"
  | "architecture_constraint"
  | "coding_convention"
  | "success_strategy"
  | "failure_pattern"
  | "counter_example"
  | "risk_pattern"
  | "user_preference"
  | "general_engineering"
  | "skill_usage"
  | "model_routing"
  | "evolution_experience";

export type MemoryLifecycleStatus =
  | "pending"
  | "active"
  | "stale"
  | "quarantined"
  | "archived"
  | "retired";

export interface MemoryEvidenceSource {
  path: string;
  hash: string;
  excerptHash?: string;
  verifiedAt: string;
}

export interface MemoryRecord {
  id: string;
  projectId: string | null;
  isGlobal: boolean;
  type: MemoryType;
  legacyKind?: "decision" | "pitfall" | "rule";
  content: string;
  source: string;
  evidence: MemoryEvidenceSource[];
  scope: string;
  applicableConditions: string[];
  inapplicableConditions: string[];
  confidence: number;
  createdAt: string;
  lastVerifiedAt: string;
  useCount: number;
  successCount: number;
  failureCount: number;
  expiresAt: string | null;
  version: number;
  supersedesId: string | null;
  supersededById: string | null;
  status: MemoryLifecycleStatus;
  riskLevel: "low" | "medium" | "high";
  origin: TrustOrigin;
}

export type SkillLifecycleState =
  | "draft"
  | "candidate"
  | "evaluating"
  | "rejected"
  | "canary"
  | "active"
  | "degraded"
  | "quarantined"
  | "retired"
  | "archived";

export type SkillOptimizationStrategy =
  | "A_MINIMAL"
  | "B_REWRITE"
  | "C_CONDENSE"
  | "D_ADD_CONSTRAINT"
  | "E_REMOVE_BAD"
  | "F_MERGE"
  | "G_SPLIT"
  | "H_GENERATED"
  | "I_DESCRIPTION"
  | "J_OFFLOAD_REF";

export interface SkillCandidateSpec {
  id: string;
  skillId: string;
  parentVersion: string;
  strategy: SkillOptimizationStrategy;
  sourceMemoryIds: string[];
  reason: string;
  diffSummary: string;
  beforeContent: string;
  afterContent: string;
  auxiliaryFiles?: Array<{ relativePath: string; content: string }>;
  expectedGain: string;
  riskScope: string[];
  applicableTasks: string[];
  evaluationPlan: string;
  integrityHash: string;
  state: SkillLifecycleState;
  createdAt: string;
}

export type ExperimentDatasetSplit =
  | "development"
  | "validation"
  | "holdout"
  | "regression"
  | "canary"
  | "critical";

export type MetricStatus = "measured" | "estimated" | "unknown" | "unavailable";

export interface MetricValue<T = number> {
  value: T | null;
  status: MetricStatus;
  sampleSize?: number;
  reason?: string;
}

export interface EvaluationMetrics25 {
  taskSuccessRate: MetricValue;
  firstPassRate: MetricValue;
  autoRecoveryRate: MetricValue;
  falseCompletionRate: MetricValue;
  regressionRate: MetricValue;
  repeatFailureRate: MetricValue;
  userCorrectionRate: MetricValue;
  requirementSatisfactionRate: MetricValue;
  meanDurationMs: MetricValue;
  p95DurationMs: MetricValue;
  tokenConsumption: MetricValue;
  costUsd: MetricValue;
  costPerSuccessUsd: MetricValue;
  agentCallCount: MetricValue;
  toolCallCount: MetricValue;
  contextPrecision: MetricValue;
  contextRecall: MetricValue;
  memoryEffectiveness: MetricValue;
  skillUsageGain: MetricValue;
  multiAgentCollaborationGain: MetricValue;
  codeModificationScope: MetricValue;
  testCoverageDelta: MetricValue;
  maintenanceCost: MetricValue;
  evolutionSuccessRate: MetricValue;
  costPerEffectiveEvolutionUsd: MetricValue;
}

export interface StatisticalComparison {
  baselineMean: number;
  candidateMean: number;
  delta: number;
  relativeDelta: number;
  sampleCount: number;
  pValue: number | null;
  confidenceInterval95: [number, number] | null;
  significant: boolean;
  minimumPracticalThreshold: number;
  passedThreshold: boolean;
  volatility: number | null;
  outliers: number[];
  vetoed: boolean;
  vetoReasons: string[];
}

export type CostCertainty =
  | "reserved"
  | "confirmed"
  | "estimated"
  | "unconfirmed"
  | "cancelled"
  | "potentially_billable";

export interface BudgetCaps {
  perTaskMaxCalls: number | null;
  perTaskMaxSeconds: number | null;
  perTaskMaxTokens: number | null;
  perTaskMaxUsd: number | null;
  perAgentMaxCalls: number | null;
  perHostMaxCalls: number | null;
  perModelMaxCalls: number | null;
  perExperimentMaxMinutes: number | null;
  hourlyMaxUsd: number | null;
  hourlyMaxCalls: number | null;
  dailyMaxCalls: number | null;
  dailyMaxUsd: number | null;
  weeklyMaxUsd: number | null;
  monthlyMaxUsd: number | null;
  globalMaxUsd: number | null;
  projectMaxUsd: number | null;
  maxConcurrentTasks: number;
  maxConcurrentModelCalls: number;
  maxConcurrentExperiments: number;
  maxCpuPercent: number | null;
  maxMemoryMb: number | null;
  maxDiskMb: number | null;
}

export interface CostRecord {
  id: string;
  projectId: string;
  taskId: string | null;
  experimentId: string | null;
  agentId: string | null;
  host: string | null;
  model: string | null;
  calls: number;
  tokensInput: number;
  tokensOutput: number;
  amountUsd: number | null;
  certainty: CostCertainty;
  reservedCalls: number;
  reservedUsd: number | null;
  createdAt: string;
  settledAt: string | null;
}

export interface PolicyRules {
  version: number;
  allowedProjects: string[];
  allowedDirectories: string[];
  allowedFileExtensions: string[];
  protectedFiles: string[];
  allowedCommands: string[];
  blockedCommandPatterns: string[];
  allowedHosts: string[];
  allowedModels: string[];
  allowedNetworkHosts: string[];
  allowedDeploymentTargets: string[];
  allowedImprovementTypes: (
    | "skill"
    | "memory"
    | "rule"
    | "knowledge"
    | "context_strategy"
    | "routing_strategy"
    | "prompt_template"
    | "evaluation_policy"
    | "framework_source"
    | "evolution_engine"
    | "config"
  )[];
  allowedRollbackTargets: string[];
  allowPaidModelCalls: boolean;
  allowCrossProjectShare: boolean;
  allowFrameworkSelfModify: boolean;
  allowSystemServiceInstall: boolean;
  maxCostBudgetCaps: Partial<BudgetCaps>;
  immutableInvariants: {
    preserveRecoveryKernel: boolean;
    preserveAuditEvidence: boolean;
    preserveIndependentAcceptance: boolean;
    preserveUserEdits: boolean;
  };
}

export type DeploymentObjectType =
  | "skill"
  | "memory"
  | "rule"
  | "knowledge"
  | "context_strategy"
  | "routing_strategy"
  | "prompt_template"
  | "evaluation_policy"
  | "framework_source"
  | "evolution_engine"
  | "runtime"
  | "database_schema"
  | "host_configuration";

export type CanaryStatus =
  | "active"
  | "expanding"
  | "stable"
  | "degraded"
  | "rolled_back"
  | "stopped";

export interface CanaryRecord {
  id: string;
  projectId: string;
  versionId: string;
  parentVersionId: string | null;
  objectType: DeploymentObjectType;
  targetId: string;
  targetHost: string | null;
  taskTypeFilter: string | null;
  rolloutPercent: number;
  minSampleSize: number;
  observationWindowHours: number;
  controlSamples: number;
  treatmentSamples: number;
  controlSuccesses: number;
  treatmentSuccesses: number;
  consecutiveFailures: number;
  status: CanaryStatus;
  startedAt: string;
  updatedAt: string;
  decidedAt: string | null;
  reason: string | null;
}

export interface VersionLineageRecord {
  id: string;
  projectId: string | null;
  objectType: DeploymentObjectType;
  targetId: string;
  versionTag: string;
  parentVersionId: string | null;
  sourceKind: string;
  contentDigest: string;
  modifiedFiles: string[];
  taskId: string | null;
  experimentId: string | null;
  promotionReason: string | null;
  evaluationSummary: Record<string, unknown> | null;
  compatibilityInfo: Record<string, unknown> | null;
  rollbackPlan: Record<string, unknown> | null;
  state: "candidate" | "canary" | "active" | "stable" | "rolled_back" | "archived" | "failed";
  snapshotPath: string | null;
  createdAt: string;
  activatedAt: string | null;
}

export interface EvolutionGenerationRecord {
  id: string;
  generation: number;
  parentId: string | null;
  lineageKey: string;
  targetModule: string;
  mutationType: string;
  diffSummary: string;
  codeDigest: string;
  entryPath: string | null;
  buildVerified: boolean;
  testsVerified: boolean;
  trainScore: number | null;
  holdoutScore: number | null;
  gainDelta: number | null;
  actualCostUsd: number | null;
  decision: "selected" | "rejected" | "rolled_back" | "canary" | "stable";
  selectionReason: string;
  failureReason: string | null;
  createdAt: string;
}

export interface FeedbackAnalysis {
  id: string;
  projectId: string;
  taskId: string;
  signals: string[];
  errorFingerprint: string | null;
  normalizedError: string | null;
  rootCauseHypothesis: string;
  confidence: number;
  evidenceLinks: string[];
  counterExamples: string[];
  causalLinkVerified: boolean;
  status: "confirmed" | "pending_verification" | "refuted";
  recommendedActions: string[];
  createdAt: string;
}

export interface BenchmarkCase {
  id: string;
  projectId: string | null;
  split: ExperimentDatasetSplit;
  groupKey: string;
  category: string;
  title: string;
  sourceTaskId: string | null;
  brokenRevision: string | null;
  fixedRevision: string | null;
  reproInput: Record<string, unknown>;
  assertions: Record<string, unknown>;
  verifiedBrokenFails: boolean;
  verifiedFixedPasses: boolean;
  integrityHash: string;
  version: number;
  createdAt: string;
}
