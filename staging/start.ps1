# Starts the staging coordinator on this PC for the Cloudflare Tunnel:
# checks the revision and .env, runs the tests, builds the app, starts the
# coordinator in the background and waits until it answers locally and on
# PUBLIC_ORIGIN. See staging/README.md.
#
#   .\staging\start.ps1                 committed revision, tests first
#   .\staging\start.ps1 -SkipTests      skip the test suite
#   .\staging\start.ps1 -AllowDirty     run uncommitted changes (not a release)
#   .\staging\start.ps1 -Stop           stop the coordinator this script started

param([switch]$SkipTests, [switch]$AllowDirty, [switch]$Stop)

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..')
$pidFile = Join-Path $PSScriptRoot 'coordinator.pid'
$logFile = Join-Path $PSScriptRoot 'coordinator.log'
Set-Location $root

function Stop-Coordinator {
  if (Test-Path $pidFile) {
    $old = Get-Content $pidFile
    try { Stop-Process -Id $old -ErrorAction Stop; Write-Output "stopped coordinator (pid $old)" } catch { Write-Output "coordinator (pid $old) was not running" }
    Remove-Item $pidFile
  }
}

if ($Stop) { Stop-Coordinator; exit 0 }

# 1. A committed revision, so staging runs something that can be named and tagged.
$commit = (git rev-parse --short HEAD).Trim()
$dirty = git status --porcelain
if ($dirty -and -not $AllowDirty) { throw "uncommitted changes: commit them first, or pass -AllowDirty (then this isn't a release)" }

# 2. The settings staging needs (values are never printed).
if (-not (Test-Path '.env')) { throw '.env is missing: copy .env.example and fill it in' }
$envVars = @{}
foreach ($line in Get-Content '.env') {
  if ($line -match '^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$') { $envVars[$Matches[1]] = $Matches[2].Trim() }
}
$origin = $envVars['PUBLIC_ORIGIN']
if (-not $origin -or -not $origin.StartsWith('https://')) { throw 'set PUBLIC_ORIGIN in .env to the tunnel address, e.g. https://proofpath.janithaillankoon.dev' }
if (-not $envVars['STORE_SECRET'] -or $envVars['STORE_SECRET'] -like 'replace-*') { throw 'set STORE_SECRET in .env to a random 32-byte hex secret' }
$listenHost = if ($envVars['HOST']) { $envVars['HOST'] } else { '127.0.0.1' }
if ($listenHost -ne '127.0.0.1') { throw "HOST is ${listenHost}: keep it 127.0.0.1, so only the tunnel reaches the coordinator (it speaks plain HTTP)" }
$port = if ($envVars['PORT']) { $envVars['PORT'] } else { '8787' }

# 3. Real Midnight needs the proof server (contracts/compact/README.md).
if ($envVars['PASS_PROOF_CHAIN'] -eq 'live') {
  docker start proof-server | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'PASS_PROOF_CHAIN=live but the proof-server container did not start: is Docker Desktop running?' }
  Write-Output 'proof server running; the coordinator wallet syncs for about an hour before pass proofs answer'
} else {
  Write-Output 'PASS_PROOF_CHAIN is not live: Midnight passes run on the labelled local adapter'
}

# 4. Tests and the app build.
if (-not $SkipTests) {
  npm test
  if ($LASTEXITCODE -ne 0) { throw 'tests failed: not starting staging' }
}
npm run build
if ($LASTEXITCODE -ne 0) { throw 'web build failed' }

# 5. The coordinator, in one node process so -Stop ends it.
Stop-Coordinator
$proc = Start-Process -FilePath 'node' -ArgumentList '--import', 'tsx', 'services/api/src/server.ts' `
  -WorkingDirectory $root -RedirectStandardOutput $logFile -RedirectStandardError "$logFile.err" -WindowStyle Hidden -PassThru
Set-Content -Path $pidFile -Value $proc.Id

function Wait-Ok([string]$url) {
  for ($i = 0; $i -lt 30; $i++) {
    try { if ((Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) { return $true } } catch { }
    Start-Sleep -Seconds 2
  }
  return $false
}

if (-not (Wait-Ok "http://127.0.0.1:$port/api/health")) { throw "the coordinator did not start: see $logFile and $logFile.err" }
Write-Output "coordinator up locally at $commit (pid $($proc.Id), log $logFile)"
if (Wait-Ok "$origin/api/health") {
  Write-Output "staging is live at $origin"
} else {
  Write-Output "the coordinator runs, but $origin does not answer: is the tunnel running? (cloudflared tunnel run --token-file $env:USERPROFILE\.cloudflared\proofpath-staging.token)"
}
