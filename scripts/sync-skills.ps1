#Requires -Version 5.1
<#
.SYNOPSIS
    Native Windows PowerShell launcher for syncing skills to Snow CLI, Snow App, Antigravity, and Codex.
#>
param(
    [ValidateSet("all", "snow", "snow-cli", "snow-app", "antigravity", "codex")]
    [string]$Target = "all",
    [ValidateSet("global", "project")]
    [string]$Scope = "global",
    [ValidateSet("auto", "junction", "symlink", "copy")]
    [string]$Mode = "auto",
    [string]$Project = (Get-Location).Path,
    [string]$Skills = "",
    [switch]$WithRules,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js is required to run scripts/sync-skills.mjs. Install Node.js 18+ first."
}

$scriptPath = Join-Path $PSScriptRoot "sync-skills.mjs"
$argsList = @($scriptPath, "--target", $Target, "--scope", $Scope, "--mode", $Mode, "--project", $Project)
if ($Skills) {
    $argsList += @("--skills", $Skills)
}
if ($WithRules) {
    $argsList += "--with-rules"
}
if ($DryRun) {
    $argsList += "--dry-run"
}

& node @argsList
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
