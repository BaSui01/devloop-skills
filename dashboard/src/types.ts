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
  RecoveryRecordItem,
  RegressionItem,
  RollbackItem,
  RuntimeStatusSummary,
  SkillVersionItem,
  TaskCheckpoint,
  TaskUsage,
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
