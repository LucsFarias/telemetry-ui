<#
.SYNOPSIS
  Runs telemetry-ui live on this Windows machine so other devices on the team
  network can open it in a browser (no `npm run dev` on their side).

.DESCRIPTION
  - Installs dependencies when node_modules is missing.
  - Builds the web UI when web/dist is missing or older than web/src.
  - Reads TELEMETRY_TOKEN / TELEMETRY_UI_PORT from telemetry-ui/.env.
  - Offers to add a Windows Firewall rule for the port (needs admin once).
  - Starts the backend (`npm start`), which serves the UI and prints the
    addresses to share.

  Docker Desktop cannot pass multicast to containers on Windows, so this runs
  Node directly instead of compose.live.yml.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File telemetry-ui\scripts\start-live.ps1
#>
param(
  [switch]$SkipBuild,
  [switch]$SkipFirewall,
  [switch]$AddFirewallRule   # ask for admin to create the rule (waits on the UAC prompt)
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot   # telemetry-ui/
Set-Location $root

# .env (KEY=value, # comments)
$envFile = Join-Path $root ".env"
if (Test-Path $envFile) {
  foreach ($line in Get-Content $envFile) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith("#") -or -not $t.Contains("=")) { continue }
    $k, $v = $t.Split("=", 2)
    [Environment]::SetEnvironmentVariable($k.Trim(), $v.Trim(), "Process")
  }
}

$port = if ($env:TELEMETRY_UI_PORT) { [int]$env:TELEMETRY_UI_PORT } else { 8080 }
$env:TELEMETRY_HTTP_PORT = "$port"
$env:TELEMETRY_MODE = "live"

if (-not $env:TELEMETRY_TOKEN) {
  Write-Warning "TELEMETRY_TOKEN is empty: anyone who opens the page can command robots. Set it in telemetry-ui\.env."
}

Write-Host "[1/4] Checking dependencies..."
if (-not (Test-Path (Join-Path $root "node_modules"))) {
  Write-Host "Installing backend dependencies..."
  npm ci
  if (-not $?) { throw "npm ci failed" }
}
if (-not (Test-Path (Join-Path $root "web\node_modules"))) {
  Write-Host "Installing web dependencies..."
  npm --prefix web ci
  if (-not $?) { throw "npm --prefix web ci failed" }
}

if (-not $SkipBuild) {
  Write-Host "[2/4] Checking web build..."
  $dist = Join-Path $root "web\dist\index.html"
  # Recurse only into web\src: in Windows PowerShell, a file path together with
  # -Recurse searches the whole parent folder (web\node_modules) for that name.
  $sources = @(Get-ChildItem -LiteralPath (Join-Path $root "web\src") -Recurse -File) +
    @(Get-Item -LiteralPath (Join-Path $root "web\index.html"))
  $newestSrc = ($sources | Measure-Object -Property LastWriteTime -Maximum).Maximum
  if (-not (Test-Path $dist) -or (Get-Item $dist).LastWriteTime -lt $newestSrc) {
    Write-Host "      building web UI..."
    npm run build:web
    if (-not $?) { throw "web build failed" }
  }
}

if (-not $SkipFirewall) {
  Write-Host "[3/4] Checking firewall rule for port $port..."
  $ruleName = "telemetry-ui $port"
  $rule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
  $cmd = "New-NetFirewallRule -DisplayName '$ruleName' -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private,Domain"
  if ($rule) {
    Write-Host "      ok ('$ruleName' exists)"
  } elseif ($AddFirewallRule) {
    # Only on request: the UAC prompt often opens behind VS Code and the script
    # would wait on it with no visible sign.
    Write-Host "      adding '$ruleName' - accept the Windows admin prompt (check the taskbar if you don't see it)"
    try {
      Start-Process powershell -Verb RunAs -Wait -ArgumentList "-NoProfile", "-Command", $cmd
    } catch {
      Write-Warning "Firewall rule not added: $($_.Exception.Message)"
    }
  } else {
    Write-Warning "No firewall rule for port ${port}: other devices may not connect. Once, in an admin PowerShell:`n  $cmd`nor rerun this script with -AddFirewallRule."
  }
}

Write-Host "[4/4] Starting telemetry-ui live on port $port (Ctrl+C to stop)..."
Write-Host "      The terminal stays busy while the server runs: that is expected."
npm start
