export type NavPageId =
  | "home"
  | "graph"
  | "tasks"
  | "agents"
  | "changes"
  | "checks"
  | "memory"
  | "design"
  | "health"
  | "evolution";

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
}

export interface FileEdge {
  id: number;
  n: number;
  kind: string;
  line: number | null;
}

export interface FileIndexNode {
  path: string;
  id: number;
  incoming: FileEdge[];
  outbound: FileEdge[];
}
