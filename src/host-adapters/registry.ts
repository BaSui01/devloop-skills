import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EventType, HostId, TrustLevel } from "../core/types.js";
import { nowIso, stableHash } from "../core/utils.js";
import { emitEventSafe, recordEventInStorage } from "../events/bus.js";
import { openStorage, type StorageHandle } from "../storage/store.js";

export interface HostCapabilities {
  supportsDirectSessionHook: boolean;
  supportsHeadlessExec: boolean;
  supportsMcp: boolean;
  supportsSubagents: boolean;
  supportsModelSelection: boolean;
  supportsFileObservations: boolean;
  supportsCheckReceipts: boolean;
  fallbackPath: string;
}

export interface HostProbeResult {
  id: HostId;
  displayName: string;
  available: boolean;
  configured: boolean;
  binaryVersion: string | null;
  capabilities: HostCapabilities;
  trustLevel: TrustLevel;
  notes: string[];
}

export interface HostObservationInput {
  host: HostId;
  eventType: EventType;
  taskId?: string | null;
  sessionId?: string | null;
  agentId?: string | null;
  trustLevel?: TrustLevel;
  dedupKey?: string;
  payload: Record<string, unknown>;
}

const ADAPTER_SPECS: Record<
  HostId,
  {
    displayName: string;
    binary?: string;
    versionArgs?: string[];
    capabilities: HostCapabilities;
    configChecks: (projectDir: string) => boolean;
  }
> = {
  codex: {
    displayName: "Codex",
    binary: "codex",
    versionArgs: ["--version"],
    capabilities: {
      supportsDirectSessionHook: false,
      supportsHeadlessExec: true,
      supportsMcp: true,
      supportsSubagents: true,
      supportsModelSelection: true,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "CLI exec + .codex/config.toml MCP + Git/check observation",
    },
    configChecks: (dir) => existsSync(join(dir, "AGENTS.md")) && existsSync(join(dir, ".agents", "skills")),
  },
  antigravity: {
    displayName: "Antigravity",
    binary: "agy",
    versionArgs: ["--version"],
    capabilities: {
      supportsDirectSessionHook: false,
      supportsHeadlessExec: true,
      supportsMcp: true,
      supportsSubagents: true,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "CLI print + MCP server + .agents/devloop-roles",
    },
    configChecks: (dir) => existsSync(join(dir, "AGENTS.md")) && existsSync(join(dir, ".agents", "devloop-roles")),
  },
  "snow-cli": {
    displayName: "Snow CLI",
    binary: "snow",
    versionArgs: ["--version"],
    capabilities: {
      supportsDirectSessionHook: true,
      supportsHeadlessExec: true,
      supportsMcp: true,
      supportsSubagents: true,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "Native Snow workflow hooks + .snow/settings.json MCP",
    },
    configChecks: (dir) => existsSync(join(dir, "ROLE.md")) && existsSync(join(dir, ".snow", "hooks")),
  },
  snow: {
    displayName: "Snow CLI (alias)",
    binary: "snow",
    versionArgs: ["--version"],
    capabilities: {
      supportsDirectSessionHook: true,
      supportsHeadlessExec: true,
      supportsMcp: true,
      supportsSubagents: true,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "Maps to snow-cli",
    },
    configChecks: (dir) => existsSync(join(dir, "ROLE.md")) && existsSync(join(dir, ".snow", "skills")),
  },
  "snow-app": {
    displayName: "Snow App",
    capabilities: {
      supportsDirectSessionHook: true,
      supportsHeadlessExec: Boolean(process.env.DEVLOOP_SNOW_APP_BRIDGE),
      supportsMcp: true,
      supportsSubagents: true,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "Desktop plugin MCP handoff + config-manage hooks + optional DEVLOOP_SNOW_APP_BRIDGE",
    },
    configChecks: (dir) => existsSync(join(dir, ".snow", "devloop-app")),
  },
  "devloop-cli": {
    displayName: "DevLoop CLI",
    capabilities: {
      supportsDirectSessionHook: true,
      supportsHeadlessExec: true,
      supportsMcp: false,
      supportsSubagents: true,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "Direct local execution & check receipts",
    },
    configChecks: () => true,
  },
  mcp: {
    displayName: "MCP Server",
    capabilities: {
      supportsDirectSessionHook: true,
      supportsHeadlessExec: false,
      supportsMcp: true,
      supportsSubagents: false,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "Structured MCP tool calls & task receipts",
    },
    configChecks: (dir) => existsSync(join(dir, ".mcp.json")) || existsSync(join(dir, ".agents")),
  },
  stdio: {
    displayName: "Generic Stdio Adapter",
    capabilities: {
      supportsDirectSessionHook: false,
      supportsHeadlessExec: true,
      supportsMcp: false,
      supportsSubagents: false,
      supportsModelSelection: false,
      supportsFileObservations: true,
      supportsCheckReceipts: true,
      fallbackPath: "Structured JSON stdin/stdout protocol",
    },
    configChecks: () => true,
  },
};

function probeBinary(binary: string, args: string[]): { present: boolean; version: string | null } {
  try {
    const res = spawnSync(binary, args, {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    if (res.error?.message?.includes("ENOENT")) {
      return { present: false, version: null };
    }
    const ver = (res.stdout || res.stderr || "").trim().split(/\r?\n/)[0]?.slice(0, 80) ?? null;
    return { present: res.status === 0 || Boolean(ver), version: ver || null };
  } catch {
    return { present: false, version: null };
  }
}

export class HostAdapterRegistry {
  probeHost(hostId: HostId, projectDir: string): HostProbeResult {
    const normalizedId = hostId === "snow" ? "snow-cli" : hostId;
    const spec = ADAPTER_SPECS[normalizedId];
    if (!spec) {
      throw new Error(`Unsupported host adapter: ${hostId}`);
    }

    const notes: string[] = [];
    let available = false;
    let binaryVersion: string | null = null;

    if (spec.binary) {
      const bin = probeBinary(spec.binary, spec.versionArgs ?? ["--version"]);
      available = bin.present;
      binaryVersion = bin.version;
      if (!available) notes.push(`Binary "${spec.binary}" not found in PATH; using ${spec.capabilities.fallbackPath}`);
    } else if (normalizedId === "snow-app") {
      available = spec.configChecks(projectDir) || Boolean(process.env.DEVLOOP_SNOW_APP_BRIDGE);
      if (!process.env.DEVLOOP_SNOW_APP_BRIDGE) {
        notes.push("Desktop automation bridge not set; operating via MCP plugin & hooks fallback");
      }
    } else {
      available = true;
    }

    const configured = spec.configChecks(projectDir);
    if (!configured) notes.push(`Project integration incomplete for ${normalizedId}; run devloop-skills init --target ${normalizedId}`);

    return {
      id: normalizedId,
      displayName: spec.displayName,
      available,
      configured,
      binaryVersion,
      capabilities: spec.capabilities,
      trustLevel: available && configured ? "host-verified" : "devloop-observed",
      notes,
    };
  }

  compatibilityReport(projectDir: string, storage?: StorageHandle): {
    checkedAt: string;
    hosts: HostProbeResult[];
  } {
    const ids: HostId[] = ["codex", "antigravity", "snow-cli", "snow-app", "devloop-cli", "mcp", "stdio"];
    const hosts = ids.map((id) => this.probeHost(id, projectDir));
    if (storage) {
      const now = nowIso();
      storage.transaction((db) => {
        const stmt = db.prepare(`
          INSERT INTO hosts(id, display_name, capabilities_json, available, last_probed_at, health_status)
          VALUES(?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            display_name = excluded.display_name,
            capabilities_json = excluded.capabilities_json,
            available = excluded.available,
            last_probed_at = excluded.last_probed_at,
            health_status = excluded.health_status
        `);
        for (const h of hosts) {
          stmt.run(
            h.id,
            h.displayName,
            JSON.stringify(h.capabilities),
            h.available ? 1 : 0,
            now,
            h.available && h.configured ? "healthy" : h.available ? "unconfigured" : "unavailable"
          );
        }
      });
    }
    return { checkedAt: nowIso(), hosts };
  }

  ingestObservation(projectDir: string, obs: HostObservationInput, storage?: StorageHandle) {
    // Strip any raw conversation transcripts, secrets, or environment values before persistence.
    const cleanPayload: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obs.payload)) {
      if (/^(?:rawPrompt|rawTranscript|env|credentials|cookies|secret|token|authorization)$/i.test(k)) continue;
      cleanPayload[k] = v;
    }
    const eventInput = {
      type: obs.eventType,
      host: obs.host === "snow" ? "snow-cli" : obs.host,
      taskId: obs.taskId ?? null,
      sessionId: obs.sessionId ?? null,
      agentId: obs.agentId ?? null,
      trustLevel: obs.trustLevel ?? (obs.host === "snow-cli" || obs.host === "snow-app" ? "host-verified" : "devloop-observed"),
      dedupKey: obs.dedupKey ?? stableHash({ host: obs.host, type: obs.eventType, taskId: obs.taskId, payload: cleanPayload }),
      payload: cleanPayload,
    };

    if (storage) {
      return recordEventInStorage(storage, eventInput);
    }
    return emitEventSafe(projectDir, eventInput);
  }
}

export function registerHostSession(
  storage: StorageHandle,
  input: { host: HostId; externalSessionId?: string | null; metadata?: Record<string, unknown> }
): string {
  const sessionId = stableHash({
    projectId: storage.projectId,
    host: input.host,
    ext: input.externalSessionId ?? nowIso(),
  }).slice(0, 24);
  const now = nowIso();
  storage.transaction((db) => {
    db.prepare(`
      INSERT OR IGNORE INTO sessions(id, project_id, host_id, external_session_id, started_at, ended_at, status, trust_level, metadata_json)
      VALUES(?,?,?,?,?,NULL,'active','host-verified',?)
    `).run(sessionId, storage.projectId, input.host, input.externalSessionId ?? null, now, JSON.stringify(input.metadata ?? {}));
  });
  recordEventInStorage(storage, {
    type: "session.started",
    host: input.host,
    sessionId,
    trustLevel: "host-verified",
    dedupKey: `session.started:${sessionId}`,
    payload: { externalSessionId: input.externalSessionId ?? null },
  });
  return sessionId;
}

export function listHostHealth(projectDir: string): HostProbeResult[] {
  const registry = new HostAdapterRegistry();
  const storage = openStorage(projectDir);
  try {
    return registry.compatibilityReport(projectDir, storage).hosts;
  } finally {
    storage.close();
  }
}
