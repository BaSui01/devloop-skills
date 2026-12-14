export type {
  AcceptanceItem,
  AgentHandoff,
  ArtifactItem,
  AuditRecordItem,
  BaselineFrame,
  BudgetSummary,
  CanaryItem,
  ChangeItem,
  CheckRecord,
  ClosedLoopStage,
  CodingEvalCard,
  DashboardData,
  EvolutionDimension,
  EvolutionGroup,
  EvolutionMetricKey,
  EvolutionReport,
  ExperimentItem,
  GenerationItem,
  GoalItem,
  GraphData,
  GraphLinkTuple,
  HandoffMemoItem,
  HealthFinding,
  HealthHistoryItem,
  HealthReport,
  HostStatusItem,
  LessonItem,
  MemoryRecord,
  NavPageId,
  ParallelState,
  ParallelWorker,
  PolicyChangeItem,
  QueuedTaskItem,
  RecoveryRecordItem,
  RegressionItem,
  RollbackItem,
  RuntimeStatusSummary,
  SkillCatalogCard,
  SkillsCatalogSummary,
  SkillVersionItem,
  TaskCheckpoint,
  TaskUsage,
  TieredGateDisplay,
  UsageEvent,
  VisualBaseline,
} from "../../dist/dashboard-contract.js";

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

export interface DashboardFilters {
  timeRange: "all" | "24h" | "7d" | "30d";
  host: string;
  skill: string;
}
