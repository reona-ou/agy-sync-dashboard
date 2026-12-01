param(
  [string]$SyncDir = "",
  [string]$DeviceName = "",
  [ValidateSet("", "zh-CN", "en", "ja")]
  [string]$Language = ""
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ManageMjs = Join-Path $RepoRoot "manage.mjs"

function Test-ModernNode([string]$NodeBin) {
  if (-not $NodeBin -or -not (Test-Path $NodeBin)) {
    return $false
  }
  try {
    $ver = (& $NodeBin --version 2>$null)
    if ($LASTEXITCODE -ne 0 -or -not $ver) {
      return $false
    }
    if ($ver.Trim() -match '^v?(\d+)\.(\d+)') {
      $major = [int]$Matches[1]
      $minor = [int]$Matches[2]
      return ($major -gt 22) -or ($major -eq 22 -and $minor -ge 5)
    }
  } catch {}
  return $false
}

function Find-NodeExecutable {
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($env:APPDATA) {
    $candidates.Add((Join-Path $env:APPDATA "Antigravity\bin\agy-node.cmd"))
  }
  if ($env:LOCALAPPDATA) {
    $candidates.Add((Join-Path $env:LOCALAPPDATA "Programs\antigravity\resources\app\extensions\antigravity\bin\node.exe"))
    $candidates.Add((Join-Path $env:LOCALAPPDATA "Programs\antigravity\resources\app\node.exe"))
    $candidates.Add((Join-Path $env:LOCALAPPDATA "Programs\Antigravity\resources\app\node.exe"))
  }

  $pathNodes = Get-Command "node" -All -ErrorAction SilentlyContinue
  foreach ($cmd in $pathNodes) {
    if ($cmd.Source) {
      $candidates.Add($cmd.Source)
    }
  }

  $seen = @{}
  foreach ($cand in $candidates) {
    if (-not $cand -or $seen.ContainsKey($cand)) { continue }
    $seen[$cand] = $true
    if (Test-ModernNode $cand) {
      return $cand
    }
  }
  return $null
}

$NodeCmd = Find-NodeExecutable
if (-not $NodeCmd) {
  Write-Error "Node.js 22.5+ (or Antigravity bundled agy-node) is required. Install Antigravity or Node.js 22.5+ and retry."
  exit 1
}

Write-Host "Using Node.js ($NodeCmd)"

$ArgsList = @($ManageMjs, "install")
if ($Language) { $ArgsList += @("--language", $Language) }
if ($SyncDir) { $ArgsList += @("--sync-dir", $SyncDir) }
if ($DeviceName) { $ArgsList += @("--device-name", $DeviceName) }

& $NodeCmd @ArgsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "`nRunning initial sync..."
& $NodeCmd $ManageMjs sync
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
