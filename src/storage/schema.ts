import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CURRENT_SCHEMA_VERSION = 2;

const __storageDir = dirname(fileURLToPath(import.meta.url));

export function loadCodeGraphSchemaSql(): string {
  const candidates = [
    join(__storageDir, "code-graph.sql"),
    resolve(__storageDir, "../../src/storage/code-graph.sql"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return readFileSync(candidate, "utf8");
    }
  }
  throw new Error("Missing code-graph.sql schema asset");
}

export const CODE_GRAPH_FTS_MARKER = "-- FTS5 Dual-Track Indexes + Triggers";

export const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS legacy_imports (
  source_key TEXT PRIMARY KEY,
  source_hash TEXT NOT NULL,
  records_imported INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  stack_json TEXT NOT NULL DEFAULT '[]',
  fingerprint TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  path TEXT NOT NULL,
  kind TEXT NOT NULL,
  branch TEXT,
  head_sha TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hosts (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  capabilities_json TEXT NOT NULL,
  available INTEGER NOT NULL DEFAULT 0,
  last_probed_at TEXT,
  health_status TEXT NOT NULL DEFAULT 'unknown'
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  external_session_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL,
  trust_level TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  version TEXT NOT NULL,
  goal TEXT NOT NULL,
  mode TEXT NOT NULL,
  phase TEXT NOT NULL,
  queue_status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  budget INTEGER NOT NULL DEFAULT 6,
  attempts INTEGER NOT NULL DEFAULT 0,
  scope_json TEXT NOT NULL DEFAULT '["."]',
  criteria_json TEXT NOT NULL DEFAULT '[]',
  required_json TEXT NOT NULL DEFAULT '[]',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  checks_json TEXT NOT NULL DEFAULT '[]',
  diagnoses_json TEXT NOT NULL DEFAULT '[]',
  timeline_json TEXT NOT NULL DEFAULT '[]',
  usage_json TEXT,
  feedback_json TEXT,
  required_check TEXT,
  final_approval INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  dedup_key TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_id, queue_status, priority DESC, started_at ASC);
CREATE INDEX IF NOT EXISTS idx_tasks_project_ended ON tasks(project_id, ended_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_dedup ON tasks(project_id, dedup_key) WHERE dedup_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_attempts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL,
  host_id TEXT,
  model TEXT,
  strategy_json TEXT,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_attempts_task ON task_attempts(task_id, attempt_no);

CREATE TABLE IF NOT EXISTS task_queue (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  next_run_at TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_queue_schedule ON task_queue(status, next_run_at, priority DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_idemp ON task_queue(project_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS task_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  task_id TEXT,
  session_id TEXT,
  agent_id TEXT,
  host TEXT NOT NULL,
  type TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  causation_id TEXT,
  correlation_id TEXT,
  trust_level TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  dedup_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL DEFAULT '{}',
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_events_proj_time ON task_events(project_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_events_task ON task_events(task_id, seq);
CREATE INDEX IF NOT EXISTS idx_events_type ON task_events(type, seq);

CREATE TABLE IF NOT EXISTS events_archive (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  task_id TEXT,
  type TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  archived_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  session_id TEXT,
  host TEXT NOT NULL,
  role TEXT NOT NULL,
  model TEXT,
  read_only INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  duration_ms INTEGER,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_task ON agent_runs(task_id);

CREATE TABLE IF NOT EXISTS agent_messages_metadata (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  agent_run_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  byte_length INTEGER NOT NULL,
  digest TEXT NOT NULL,
  trust_origin TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_calls (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  agent_run_id TEXT,
  host TEXT NOT NULL,
  model TEXT NOT NULL,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  certainty TEXT NOT NULL DEFAULT 'unconfirmed',
  latency_ms INTEGER,
  status TEXT NOT NULL,
  error_code TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_calls_proj ON model_calls(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tool_calls (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  agent_run_id TEXT,
  tool_name TEXT NOT NULL,
  target_scope TEXT,
  ok INTEGER NOT NULL,
  exit_code INTEGER,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_calls_task ON tool_calls(task_id);

CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  source TEXT NOT NULL,
  trust_level TEXT NOT NULL,
  corrected INTEGER,
  regression INTEGER,
  false_completion INTEGER,
  model TEXT,
  skills_json TEXT NOT NULL DEFAULT '[]',
  relevant_json TEXT NOT NULL DEFAULT '[]',
  memory_votes_json TEXT NOT NULL DEFAULT '{}',
  tokens INTEGER,
  questions INTEGER,
  cause TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_feedback_task ON feedback(task_id);

CREATE TABLE IF NOT EXISTS diagnoses (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  error_fingerprint TEXT NOT NULL,
  normalized_error TEXT NOT NULL,
  hypothesis TEXT NOT NULL,
  confidence REAL NOT NULL,
  causal_verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  counter_examples_json TEXT NOT NULL DEFAULT '[]',
  actions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_diagnoses_fp ON diagnoses(project_id, error_fingerprint);

CREATE TABLE IF NOT EXISTS lessons (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  module TEXT NOT NULL DEFAULT '.',
  sources_json TEXT NOT NULL DEFAULT '[]',
  support_json TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'pending',
  confidence REAL NOT NULL DEFAULT 0.5,
  decision_memory_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lessons_state ON lessons(project_id, state);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  is_global INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL,
  legacy_kind TEXT,
  content TEXT NOT NULL,
  normalized_content TEXT NOT NULL,
  source TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '.',
  applicable_conditions_json TEXT NOT NULL DEFAULT '[]',
  inapplicable_conditions_json TEXT NOT NULL DEFAULT '[]',
  confidence REAL NOT NULL DEFAULT 0.7,
  use_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  supersedes_id TEXT,
  superseded_by_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  risk_level TEXT NOT NULL DEFAULT 'low',
  origin TEXT NOT NULL DEFAULT 'devloop-observed',
  created_at TEXT NOT NULL,
  last_verified_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories(project_id, is_global, status, type);

CREATE TABLE IF NOT EXISTS memory_sources (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  path TEXT NOT NULL,
  hash TEXT NOT NULL,
  excerpt_hash TEXT,
  verified_at TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_memory_sources_mid ON memory_sources(memory_id);

CREATE TABLE IF NOT EXISTS memory_feedback (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  task_id TEXT,
  vote TEXT NOT NULL,
  context_hit INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_fb_mid ON memory_feedback(memory_id);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  current_version_id TEXT,
  state TEXT NOT NULL DEFAULT 'active',
  dependencies_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  parent_version_id TEXT,
  strategy TEXT NOT NULL,
  content TEXT NOT NULL,
  digest TEXT NOT NULL,
  reason TEXT,
  state TEXT NOT NULL,
  source_memories_json TEXT NOT NULL DEFAULT '[]',
  diff_summary TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skill_versions_skill ON skill_versions(skill_id, created_at DESC);

CREATE TABLE IF NOT EXISTS skill_usage (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  task_id TEXT,
  recommended INTEGER NOT NULL DEFAULT 0,
  loaded INTEGER NOT NULL DEFAULT 0,
  actually_used INTEGER NOT NULL DEFAULT 0,
  outcome TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skill_usage_skill ON skill_usage(project_id, skill_id);

CREATE TABLE IF NOT EXISTS benchmark_cases (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  split TEXT NOT NULL,
  group_key TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  source_task_id TEXT,
  broken_revision TEXT,
  fixed_revision TEXT,
  repro_json TEXT NOT NULL,
  assertions_json TEXT NOT NULL,
  verified_broken_fails INTEGER NOT NULL DEFAULT 0,
  verified_fixed_passes INTEGER NOT NULL DEFAULT 0,
  integrity_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bench_split ON benchmark_cases(split, category);

CREATE TABLE IF NOT EXISTS regression_cases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  error_fingerprint TEXT NOT NULL,
  check_digest TEXT,
  exit_code INTEGER,
  recovered INTEGER NOT NULL DEFAULT 0,
  test_file TEXT,
  benchmark_case_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_regression_proj ON regression_cases(project_id, error_fingerprint);

CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  key TEXT UNIQUE,
  state TEXT NOT NULL,
  baseline_digest TEXT,
  candidate_digest TEXT,
  workspace_path TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiments_proj ON experiments(project_id, state, created_at DESC);

CREATE TABLE IF NOT EXISTS experiment_trials (
  id TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL,
  trial_index INTEGER NOT NULL,
  order_mode TEXT NOT NULL,
  seed INTEGER NOT NULL,
  baseline_score REAL,
  candidate_score REAL,
  veto INTEGER NOT NULL DEFAULT 0,
  regressions_json TEXT NOT NULL DEFAULT '[]',
  metrics_json TEXT NOT NULL DEFAULT '{}',
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trials_exp ON experiment_trials(experiment_id);

CREATE TABLE IF NOT EXISTS evaluation_results (
  id TEXT PRIMARY KEY,
  experiment_id TEXT,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  split TEXT NOT NULL,
  eligible INTEGER NOT NULL,
  metrics_25_json TEXT NOT NULL,
  stats_json TEXT NOT NULL,
  veto_reasons_json TEXT NOT NULL DEFAULT '[]',
  evaluator_digest TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_eval_exp ON evaluation_results(experiment_id);

CREATE TABLE IF NOT EXISTS evolution_goals (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  priority REAL NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evolution_decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  goal_id TEXT,
  experiment_id TEXT,
  decision TEXT NOT NULL,
  reason TEXT NOT NULL,
  metrics_delta_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evolution_policies (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  parent_id TEXT,
  policy_json TEXT NOT NULL,
  train_gain REAL,
  holdout_gain REAL,
  accepted INTEGER NOT NULL,
  seen_samples INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evolution_generations (
  id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  parent_id TEXT,
  lineage_key TEXT NOT NULL,
  target_module TEXT NOT NULL,
  mutation_type TEXT NOT NULL,
  diff_summary TEXT NOT NULL,
  code_digest TEXT NOT NULL,
  entry_path TEXT,
  build_verified INTEGER NOT NULL DEFAULT 0,
  tests_verified INTEGER NOT NULL DEFAULT 0,
  train_score REAL,
  holdout_score REAL,
  gain_delta REAL,
  actual_cost_usd REAL,
  decision TEXT NOT NULL,
  selection_reason TEXT NOT NULL,
  failure_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evo_gen_lineage ON evolution_generations(lineage_key, generation);

CREATE TABLE IF NOT EXISTS deployment_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  object_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  version_tag TEXT NOT NULL,
  parent_version_id TEXT,
  digest TEXT NOT NULL,
  snapshot_path TEXT,
  state TEXT NOT NULL,
  compatibility_json TEXT,
  created_at TEXT NOT NULL,
  activated_at TEXT
);

CREATE TABLE IF NOT EXISTS canary_results (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  parent_version_id TEXT,
  object_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_host TEXT,
  task_type_filter TEXT,
  rollout_percent INTEGER NOT NULL DEFAULT 10,
  min_sample_size INTEGER NOT NULL DEFAULT 3,
  observation_window_hours REAL NOT NULL DEFAULT 24,
  control_samples INTEGER NOT NULL DEFAULT 0,
  treatment_samples INTEGER NOT NULL DEFAULT 0,
  control_successes INTEGER NOT NULL DEFAULT 0,
  treatment_successes INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  reason TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS rollback_records (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  version_id TEXT NOT NULL,
  restored_version_id TEXT,
  object_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  failed_pattern_digest TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resource_budgets (
  scope_key TEXT PRIMARY KEY,
  period_key TEXT NOT NULL,
  reserved_calls INTEGER NOT NULL DEFAULT 0,
  spent_calls INTEGER NOT NULL DEFAULT 0,
  reserved_tokens INTEGER NOT NULL DEFAULT 0,
  spent_tokens INTEGER NOT NULL DEFAULT 0,
  reserved_usd REAL NOT NULL DEFAULT 0,
  spent_usd REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cost_records (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT,
  experiment_id TEXT,
  agent_id TEXT,
  host TEXT,
  model TEXT,
  calls INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  amount_usd REAL,
  certainty TEXT NOT NULL,
  reserved_calls INTEGER NOT NULL DEFAULT 0,
  reserved_usd REAL,
  created_at TEXT NOT NULL,
  settled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cost_proj_time ON cost_records(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_records (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  allowed INTEGER NOT NULL,
  reason TEXT,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_records(created_at DESC);

CREATE TABLE IF NOT EXISTS runtime_checkpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  component TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  checksum TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_checkpoint_comp ON runtime_checkpoints(project_id, component, entity_id);

CREATE TABLE IF NOT EXISTS job_leases (
  lease_key TEXT PRIMARY KEY,
  holder_pid INTEGER NOT NULL,
  holder_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dead_letter_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS version_lineage (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  object_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  version_tag TEXT NOT NULL,
  parent_version_id TEXT,
  source_kind TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  modified_files_json TEXT NOT NULL DEFAULT '[]',
  task_id TEXT,
  experiment_id TEXT,
  promotion_reason TEXT,
  evaluation_summary_json TEXT,
  compatibility_json TEXT,
  rollback_plan_json TEXT,
  state TEXT NOT NULL,
  snapshot_path TEXT,
  created_at TEXT NOT NULL,
  activated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_lineage_obj ON version_lineage(object_type, target_id, created_at DESC);
`;
