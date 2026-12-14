export type NavPageId =
  | "home"
  | "graph"
  | "tasks"
  | "agents"
  | "changes"
  | "checks"
  | "skills"
  | "memory"
  | "design"
  | "health"
  | "evolution"
  | "autonomy"
  | "lineage"
  | "telemetry";

export type EvolutionDimension =
  | "versions"
  | "hosts"
  | "models"
  | "skills"
  | "strategies";

export interface AcceptanceItem {
  criterion: string;
  status: string;
  evidence: string;
}

export interface CheckRecord {
  gate: string;
  at: string;
  ok: boolean;
  exitCode: number | null;
}

export interface ArtifactItem {
  name: string;
  path: string;
}

export interface UsageEvent {
  role: string;
  host: string;
  at: string;
  durationMs: number | null;
  status: string;
}

export interface TaskUsage {
  calls: number | null;
  maxCalls: number | null;
  startedAt: string;
  deadline: string;
  estimatedCostUsd: number | null;
  maxCostUsd: number | null;
  lastBlock: string;
  repeatBlocks: number | null;
  events: UsageEvent[];
}

export interface TaskCheckpoint {
  id?: string;
  goal: string;
  phase: string;
  mode: string;
  scope: string[];
  attempts: number | null;
  budget: number | null;
  evidence: string[];
  criteria: string[];
  acceptance: AcceptanceItem[];
  checks: CheckRecord[];
  artifacts: ArtifactItem[];
  usage: TaskUsage;
}

export type GraphLinkTuple = [number, number, number, string, number | null];

export interface GraphData {
  files: string[];
  links: GraphLinkTuple[];
  edges: number;
  symbols: number;
  available: boolean;
  tokens: string[];
  components: string[];
  stack: string[];
  warnings: string[];
}

export interface ChangeItem {
  path: string;
  status: string;
  plus?: number;
  minus?: number;
}

export interface BaselineFrame {
  width: number | null;
  height: number | null;
  theme: string;
}

export interface VisualBaseline {
  name: string;
  frames: BaselineFrame[];
  browser: string;
}

export interface AgentHandoff {
  role: string;
  host: string;
  stage: string;
  readOnly: boolean;
  evidence: string[];
  attempt: number | null;
}

export interface ParallelWorker {
  id: string;
  goal: string;
  scope: string[];
  host: string;
  dependsOn: string[];
  status: string;
  files: string[];
}

export interface ParallelState {
  status: string;
  calls: number | null;
  estimatedUsd: number | null;
  workers: ParallelWorker[];
}

export interface MemoryRecord {
  kind: string;
  text: string;
  stale: boolean;
  id: string;
  sources: string[];
  confidence?: number;
  status?: string;
  type?: string;
}

export interface HealthFinding {
  path: string;
  rule: string;
  line: number | null;
  severity: string;
  message: string;
}

export interface HealthHistoryItem {
  at: string;
  warnings: number | null;
  errors: number | null;
}

export interface HealthReport {
  errors: number | null;
  warnings: number | null;
  findings: HealthFinding[];
  history: HealthHistoryItem[];
}

export type EvolutionMetricKey =
  | "successRate"
  | "firstPassRate"
  | "coverage"
  | "recoveryRate"
  | "correctionRate"
  | "repeatFailureRate"
  | "tokensPerSuccess"
  | "secondsPerSuccess"
  | "regressionRate"
  | "falseCompletionRate"
  | "unnecessaryQuestions"
  | "contextPrecision"
  | "contextRecall"
  | "memoryEffectiveness"
  | "estimatedUsdPerSuccess"
  | "callsPerSuccess";

export interface EvolutionGroup {
  name?: string;
  tasks: number | null;
  metrics: Record<EvolutionMetricKey, number | null>;
}

export interface EvolutionReport extends EvolutionGroup {
  versions: EvolutionGroup[];
  hosts: EvolutionGroup[];
  models: EvolutionGroup[];
  skills: EvolutionGroup[];
  strategies: EvolutionGroup[];
}

export interface RuntimeStatusSummary {
  daemonStatus: string;
  daemonPid: number | null;
  kernelHealthy: boolean;
  activeVersionId: string | null;
  stableVersionId: string | null;
  sqliteOk: boolean;
  sqliteSizeBytes: number;
  deadLetterCount: number;
  eventsTotal: number;
  controlEnabled: boolean;
}

export interface HostStatusItem {
  id: string;
  displayName: string;
  available: boolean;
  configured: boolean;
  binaryVersion: string | null;
  healthStatus: string;
}

export interface BudgetSummary {
  allowPaidModelCalls: boolean;
  dailyMaxCalls: number | null;
  dailySpentCalls: number;
  dailyReservedCalls: number;
  dailyMaxUsd: number | null;
  dailySpentUsd: number;
  modelCallTotal: number;
  totalTokens: number;
  byCertainty: Array<{ certainty: string; records: number; calls: number; usd: number | null }>;
}

export interface ExperimentItem {
  id: string;
  kind: string;
  targetId: string;
  state: string;
  devDelta: number | null;
  holdoutDelta: number | null;
  decision: string;
  createdAt: string;
}

export interface SkillVersionItem {
  id: string;
  skillId: string;
  strategy: string;
  state: string;
  diffSummary: string;
  reason: string;
  createdAt: string;
}

export interface CanaryItem {
  id: string;
  versionId: string;
  targetId: string;
  objectType: string;
  rolloutPercent: number;
  treatmentSamples: number;
  treatmentSuccesses: number;
  controlSamples: number;
  controlSuccesses: number;
  status: string;
  reason: string;
  startedAt: string;
}

export interface RollbackItem {
  id: string;
  versionId: string;
  restoredVersionId: string | null;
  targetId: string;
  objectType: string;
  reason: string;
  verified: boolean;
  createdAt: string;
}

export interface GenerationItem {
  id: string;
  generation: number;
  parentId: string | null;
  targetModule: string;
  mutationType: string;
  diffSummary: string;
  trainScore: number | null;
  holdoutScore: number | null;
  gainDelta: number | null;
  decision: string;
  selectionReason: string;
  createdAt: string;
}

export interface GoalItem {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  priority: number;
  status: string;
  createdAt: string;
}

export interface LessonItem {
  id: string;
  kind: string;
  text: string;
  state: string;
  confidence: number;
  createdAt: string;
}

export interface RegressionItem {
  id: string;
  title: string;
  split: string;
  category: string;
  verifiedBrokenFails: boolean;
  verifiedFixedPasses: boolean;
  createdAt: string;
}

export interface PolicyChangeItem {
  id: string;
  accepted: boolean;
  trainGain: number | null;
  holdoutGain: number | null;
  seenSamples: number;
  createdAt: string;
}

export interface AuditRecordItem {
  id: string;
  actor: string;
  action: string;
  target: string;
  allowed: boolean;
  reason: string;
  createdAt: string;
}

export interface RecoveryRecordItem {
  at: string;
  failedVersionId: string | null;
  restoredVersionId: string | null;
  reason: string;
  verified: boolean;
}

export interface SkillCatalogCard {
  id: string;
  tier: "core" | "stack" | "governance";
  matched: boolean;
  recommendedCount: number;
  usedCount: number;
  successCount: number;
  hasProbe: boolean;
  probeScript: string | null;
}

export interface SkillsCatalogSummary {
  total: number;
  core: SkillCatalogCard[];
  stackMatched: SkillCatalogCard[];
  governance: SkillCatalogCard[];
  suppressed: SkillCatalogCard[];
}

export interface TieredGateDisplay {
  name: string;
  tier: string;
  required: boolean;
  timeoutSeconds: number;
  bin: string;
}

export interface CodingEvalCard {
  id: string;
  skill: string;
  goal: string;
  scope: string[];
}

export interface HandoffMemoItem {
  id: string;
  filename: string;
  updatedAt: string;
  preview: string;
}

export interface QueuedTaskItem {
  id: string;
  taskId: string;
  goal: string;
  status: string;
  priority: number;
  retryCount: number;
  maxRetries: number;
  mode: string;
  updatedAt: string;
}

export interface ClosedLoopStage {
  id: string;
  labelZh: string;
  labelEn: string;
  state: "healthy" | "active" | "warning" | "idle";
  metric: string;
  page: NavPageId;
}

export interface DashboardData {
  project: string;
  branch: string;
  head: string;
  graph: GraphData;
  current: TaskCheckpoint | null;
  baselines: VisualBaseline[];
  history: TaskCheckpoint[];
  queue: TaskCheckpoint[];
  agents: AgentHandoff[];
  previousTeam: boolean;
  parallel: ParallelState;
  memory: MemoryRecord[];
  health: HealthReport | null;
  evolution: EvolutionReport | null;
  changes: ChangeItem[] | null;
  problems: string[];
  runtime?: RuntimeStatusSummary;
  hosts?: HostStatusItem[];
  budget?: BudgetSummary;
  experiments?: ExperimentItem[];
  skillVersions?: SkillVersionItem[];
  canaries?: CanaryItem[];
  rollbacks?: RollbackItem[];
  generations?: GenerationItem[];
  goals?: GoalItem[];
  lessons?: LessonItem[];
  regressions?: RegressionItem[];
  policies?: PolicyChangeItem[];
  audits?: AuditRecordItem[];
  recoveries?: RecoveryRecordItem[];
  skillsCatalog?: SkillsCatalogSummary;
  tieredGates?: TieredGateDisplay[];
  codingEvals?: CodingEvalCard[];
  handoffs?: HandoffMemoItem[];
  queuedTasks?: QueuedTaskItem[];
  closedLoopStatus?: ClosedLoopStage[];
}
