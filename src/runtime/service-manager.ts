import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  atomicWriteFile,
  atomicWriteJson,
  ensureDir,
  nowIso,
  readJsonSafe,
  resolveDevloopHome,
} from "../core/utils.js";
import { PolicyEngine } from "../governance/policy-engine.js";

export type ServicePlatform = "linux" | "darwin" | "win32";

export interface DaemonServiceState {
  status: "stopped" | "running" | "paused" | "not-installed";
  pid: number | null;
  projectDir: string;
  platform: NodeJS.Platform;
  installed: boolean;
  serviceFile: string;
  autostart: boolean;
  logFile: string;
  startedAt: string | null;
  pausedAt: string | null;
  lastHeartbeatAt: string | null;
}

export interface ServiceManagerOptions {
  projectDir: string;
  devloopHome?: string;
  cliEntryPath?: string;
  platform?: NodeJS.Platform;
  xdgConfigHome?: string;
  launchAgentsDir?: string;
  dryRun?: boolean;
  skipSystemRegistration?: boolean;
}

function xmlEscape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderLinuxSystemdUnit(opts: {
  nodePath: string;
  cliEntry: string;
  projectDir: string;
  logFile: string;
  devloopHome: string;
}): string {
  return `[Unit]
Description=DevLoop Autonomous Runtime (${opts.projectDir})
After=network.target

[Service]
Type=simple
WorkingDirectory=${opts.projectDir}
Environment=DEVLOOP_HOME=${opts.devloopHome}
ExecStart="${opts.nodePath}" "${opts.cliEntry}" autonomy daemon --project "${opts.projectDir}"
Restart=on-failure
RestartSec=10
StandardOutput=append:${opts.logFile}
StandardError=append:${opts.logFile}

[Install]
WantedBy=default.target
`;
}

export function renderMacLaunchAgentPlist(opts: {
  label: string;
  nodePath: string;
  cliEntry: string;
  projectDir: string;
  logFile: string;
  devloopHome: string;
  autostart: boolean;
}): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xmlEscape(opts.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(opts.nodePath)}</string>
    <string>${xmlEscape(opts.cliEntry)}</string>
    <string>autonomy</string>
    <string>daemon</string>
    <string>--project</string>
    <string>${xmlEscape(opts.projectDir)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(opts.projectDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>DEVLOOP_HOME</key>
    <string>${xmlEscape(opts.devloopHome)}</string>
  </dict>
  <key>RunAtLoad</key>
  <${opts.autostart ? "true" : "false"}/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(opts.logFile)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(opts.logFile)}</string>
</dict>
</plist>
`;
}

export function renderWindowsTaskXml(opts: {
  nodePath: string;
  cliEntry: string;
  projectDir: string;
  autostart: boolean;
}): string {
  const args = `"${opts.cliEntry}" autonomy daemon --project "${opts.projectDir}"`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    ${opts.autostart ? "<LogonTrigger><Enabled>true</Enabled></LogonTrigger>" : ""}
  </Triggers>
  <Principals>
    <Principal id="Author"><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <RestartOnFailure><Interval>PT1M</Interval><Count>3</Count></RestartOnFailure>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(opts.nodePath)}</Command>
      <Arguments>${xmlEscape(args)}</Arguments>
      <WorkingDirectory>${xmlEscape(opts.projectDir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

export class DaemonServiceManager {
  readonly homeDir: string;
  readonly runtimeDir: string;
  readonly logDir: string;
  readonly projectDir: string;
  readonly platform: NodeJS.Platform;
  readonly cliEntry: string;
  readonly xdgConfigHome: string;
  readonly launchAgentsDir: string;
  readonly skipSystemRegistration: boolean;

  constructor(opts: ServiceManagerOptions) {
    this.projectDir = resolve(opts.projectDir);
    this.homeDir = resolveDevloopHome(opts.devloopHome);
    this.runtimeDir = ensureDir(join(this.homeDir, "runtime"), 0o700);
    this.logDir = ensureDir(join(this.homeDir, "logs"), 0o700);
    this.platform = opts.platform ?? process.platform;
    this.cliEntry = opts.cliEntryPath ?? resolve(fileURLToPath(new URL("../../bin/cli.mjs", import.meta.url)));
    this.xdgConfigHome = opts.xdgConfigHome ?? process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
    this.launchAgentsDir = opts.launchAgentsDir ?? join(homedir(), "Library", "LaunchAgents");
    this.skipSystemRegistration = Boolean(opts.skipSystemRegistration);
  }

  private stateFilePath(): string {
    return join(this.runtimeDir, "daemon-state.json");
  }

  private pidFilePath(): string {
    return join(this.runtimeDir, "daemon.pid");
  }

  private controlFilePath(): string {
    return join(this.runtimeDir, "daemon.control.json");
  }

  private logFilePath(): string {
    return join(this.logDir, "daemon.log");
  }

  serviceDescriptorPath(): string {
    if (this.platform === "darwin") {
      return join(this.launchAgentsDir, "com.devloop.skills.daemon.plist");
    }
    if (this.platform === "win32") {
      return join(this.runtimeDir, "devloop-skills-task.xml");
    }
    return join(this.xdgConfigHome, "systemd", "user", "devloop-skills.service");
  }

  private isPidAlive(pid: number | null): boolean {
    if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private readRawState(): DaemonServiceState {
    const fallback: DaemonServiceState = {
      status: "not-installed",
      pid: null,
      projectDir: this.projectDir,
      platform: this.platform,
      installed: existsSync(this.serviceDescriptorPath()),
      serviceFile: this.serviceDescriptorPath(),
      autostart: false,
      logFile: this.logFilePath(),
      startedAt: null,
      pausedAt: null,
      lastHeartbeatAt: null,
    };
    const stored = readJsonSafe<DaemonServiceState>(this.stateFilePath(), fallback);
    return {
      ...fallback,
      ...stored,
      installed: existsSync(this.serviceDescriptorPath()),
      serviceFile: this.serviceDescriptorPath(),
      logFile: this.logFilePath(),
    };
  }

  private writeRawState(state: DaemonServiceState): void {
    atomicWriteJson(this.stateFilePath(), state, 0o600);
  }

  install(options: { autostart?: boolean; dryRun?: boolean; requirePolicy?: boolean } = {}): {
    installed: boolean;
    dryRun: boolean;
    serviceFile: string;
    content: string;
    autostart: boolean;
    systemRegistered: boolean;
    warnings: string[];
  } {
    if (options.requirePolicy !== false) {
      const policy = new PolicyEngine(this.projectDir, undefined, this.homeDir);
      const verdict = policy.evaluate({
        actor: "user",
        origin: "user_goal",
        action: "install_service",
        projectDir: this.projectDir,
        target: this.serviceDescriptorPath(),
      });
      if (!verdict.allowed && !this.skipSystemRegistration) {
        throw new Error(verdict.reason);
      }
    }

    const autostart = Boolean(options.autostart);
    const serviceFile = this.serviceDescriptorPath();
    const logFile = this.logFilePath();
    const content =
      this.platform === "darwin"
        ? renderMacLaunchAgentPlist({
            label: "com.devloop.skills.daemon",
            nodePath: process.execPath,
            cliEntry: this.cliEntry,
            projectDir: this.projectDir,
            logFile,
            devloopHome: this.homeDir,
            autostart,
          })
        : this.platform === "win32"
          ? renderWindowsTaskXml({
              nodePath: process.execPath,
              cliEntry: this.cliEntry,
              projectDir: this.projectDir,
              autostart,
            })
          : renderLinuxSystemdUnit({
              nodePath: process.execPath,
              cliEntry: this.cliEntry,
              projectDir: this.projectDir,
              logFile,
              devloopHome: this.homeDir,
            });

    if (options.dryRun) {
      return {
        installed: existsSync(serviceFile),
        dryRun: true,
        serviceFile,
        content,
        autostart,
        systemRegistered: false,
        warnings: [],
      };
    }

    atomicWriteFile(serviceFile, content, 0o644);
    const warnings: string[] = [];
    let systemRegistered = false;

    if (!this.skipSystemRegistration) {
      if (this.platform === "linux" && process.platform === "linux") {
        const res = spawnSync("systemctl", ["--user", "daemon-reload"], { encoding: "utf8", timeout: 5000 });
        if (res.status === 0) {
          systemRegistered = true;
          if (autostart) {
            spawnSync("systemctl", ["--user", "enable", "devloop-skills.service"], { encoding: "utf8", timeout: 5000 });
          }
        } else {
          warnings.push(`systemctl --user unavailable in this environment (${res.stderr?.trim() || res.error?.message || "skipped"})`);
        }
      } else if (this.platform === "darwin" && process.platform === "darwin" && autostart) {
        const res = spawnSync("launchctl", ["load", "-w", serviceFile], { encoding: "utf8", timeout: 5000 });
        if (res.status === 0) systemRegistered = true;
        else warnings.push(`launchctl load skipped: ${res.stderr?.trim() || res.error?.message}`);
      } else if (this.platform === "win32" && process.platform === "win32") {
        const res = spawnSync("schtasks", ["/Create", "/TN", "DevLoopSkillsDaemon", "/XML", serviceFile, "/F"], {
          encoding: "utf8",
          timeout: 5000,
        });
        if (res.status === 0) systemRegistered = true;
        else warnings.push(`schtasks registration skipped: ${res.stderr?.trim() || res.error?.message}`);
      }
    }

    const st = this.readRawState();
    st.installed = true;
    st.autostart = autostart;
    if (st.status === "not-installed") st.status = "stopped";
    this.writeRawState(st);

    return {
      installed: true,
      dryRun: false,
      serviceFile,
      content,
      autostart,
      systemRegistered,
      warnings,
    };
  }

  uninstall(): { uninstalled: boolean; serviceFile: string } {
    const state = this.status();
    if (state.status === "running" || state.status === "paused") {
      this.stop();
    }
    const serviceFile = this.serviceDescriptorPath();
    if (!this.skipSystemRegistration) {
      if (this.platform === "linux" && process.platform === "linux") {
        spawnSync("systemctl", ["--user", "disable", "--now", "devloop-skills.service"], { encoding: "utf8", timeout: 5000 });
      } else if (this.platform === "darwin" && process.platform === "darwin") {
        spawnSync("launchctl", ["unload", serviceFile], { encoding: "utf8", timeout: 5000 });
      } else if (this.platform === "win32" && process.platform === "win32") {
        spawnSync("schtasks", ["/Delete", "/TN", "DevLoopSkillsDaemon", "/F"], { encoding: "utf8", timeout: 5000 });
      }
    }
    rmSync(serviceFile, { force: true });
    rmSync(this.pidFilePath(), { force: true });
    rmSync(this.controlFilePath(), { force: true });
    const next = this.readRawState();
    next.installed = false;
    next.autostart = false;
    next.status = "not-installed";
    next.pid = null;
    this.writeRawState(next);
    return { uninstalled: true, serviceFile };
  }

  start(extraArgs: string[] = []): DaemonServiceState {
    const current = this.status();
    if (current.status === "running" && this.isPidAlive(current.pid)) {
      return current;
    }

    const logPath = this.logFilePath();
    ensureDir(this.logDir, 0o700);
    atomicWriteJson(this.controlFilePath(), { paused: false, updatedAt: nowIso() }, 0o600);

    const child = spawn(
      process.execPath,
      [this.cliEntry, "autonomy", "daemon", "--project", this.projectDir, ...extraArgs],
      {
        cwd: this.projectDir,
        detached: true,
        stdio: ["ignore", "ignore", "ignore"],
        env: { ...process.env, DEVLOOP_HOME: this.homeDir, DEVLOOP_DAEMON_LOG: logPath },
      }
    );
    child.unref();

    const pid = child.pid ?? null;
    if (pid) atomicWriteFile(this.pidFilePath(), String(pid) + "\n", 0o600);

    const next: DaemonServiceState = {
      ...current,
      status: "running",
      pid,
      startedAt: nowIso(),
      pausedAt: null,
      lastHeartbeatAt: nowIso(),
    };
    this.writeRawState(next);
    return next;
  }

  stop(): DaemonServiceState {
    const current = this.status();
    if (current.pid && this.isPidAlive(current.pid)) {
      try {
        process.kill(current.pid, "SIGTERM");
      } catch {
        // Ignore already exited
      }
    }
    rmSync(this.pidFilePath(), { force: true });
    const next: DaemonServiceState = {
      ...current,
      status: current.installed ? "stopped" : "not-installed",
      pid: null,
    };
    this.writeRawState(next);
    return next;
  }

  pause(): DaemonServiceState {
    const current = this.status();
    atomicWriteJson(this.controlFilePath(), { paused: true, updatedAt: nowIso() }, 0o600);
    const next: DaemonServiceState = {
      ...current,
      status: current.pid && this.isPidAlive(current.pid) ? "paused" : current.status,
      pausedAt: nowIso(),
    };
    this.writeRawState(next);
    return next;
  }

  resume(): DaemonServiceState {
    const current = this.status();
    atomicWriteJson(this.controlFilePath(), { paused: false, updatedAt: nowIso() }, 0o600);
    if (!current.pid || !this.isPidAlive(current.pid)) {
      return this.start();
    }
    const next: DaemonServiceState = {
      ...current,
      status: "running",
      pausedAt: null,
    };
    this.writeRawState(next);
    return next;
  }

  restart(extraArgs: string[] = []): DaemonServiceState {
    this.stop();
    return this.start(extraArgs);
  }

  status(): DaemonServiceState {
    const st = this.readRawState();
    const pid = st.pid ?? (existsSync(this.pidFilePath()) ? Number(readFileSync(this.pidFilePath(), "utf8").trim()) : null);
    const alive = this.isPidAlive(pid);
    const ctrl = readJsonSafe<{ paused?: boolean }>(this.controlFilePath(), {});
    let computedStatus: DaemonServiceState["status"] = st.installed ? "stopped" : "not-installed";
    if (alive) {
      computedStatus = ctrl.paused ? "paused" : "running";
    } else if (st.status === "paused" && !alive) {
      computedStatus = st.installed ? "stopped" : "not-installed";
    }
    return {
      ...st,
      pid: alive ? pid : null,
      status: computedStatus,
    };
  }

  health(): {
    ok: boolean;
    status: DaemonServiceState["status"];
    pidAlive: boolean;
    serviceFileExists: boolean;
    heartbeatFresh: boolean;
    issues: string[];
  } {
    const st = this.status();
    const issues: string[] = [];
    const pidAlive = this.isPidAlive(st.pid);
    const serviceFileExists = existsSync(st.serviceFile);
    const heartbeatFresh =
      Boolean(st.lastHeartbeatAt) && Date.now() - Date.parse(st.lastHeartbeatAt!) < 180_000;
    if (st.status === "running" && !pidAlive) issues.push("Daemon marked running but PID is not alive");
    if (st.installed && !serviceFileExists) issues.push("Service descriptor file is missing");
    return {
      ok: issues.length === 0,
      status: st.status,
      pidAlive,
      serviceFileExists,
      heartbeatFresh,
      issues,
    };
  }

  logs(lines = 100): string[] {
    const file = this.logFilePath();
    if (!existsSync(file) || !statSync(file).isFile()) return [];
    const content = readFileSync(file, "utf8").split(/\r?\n/);
    return content.filter(Boolean).slice(-Math.max(1, Math.min(2000, lines)));
  }

  touchHeartbeat(): void {
    const st = this.readRawState();
    st.lastHeartbeatAt = nowIso();
    this.writeRawState(st);
  }
}
