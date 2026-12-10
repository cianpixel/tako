param(
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY
)

$ErrorActionPreference = "Stop"
if ($SystemConPTY) { $BundleConPTY = $false }
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;" + $env:PATH
$env:CGO_ENABLED = "0"
$env:TAKO_DEVTOOLS = "1"

# Stop previous Tako instances cleanly before rebuilding
$devExecutables = @((Join-Path $root "tako.exe"), (Join-Path $root "tako-desktop.exe"))
$running = Get-Process -Name tako,tako-desktop -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $devExecutables -contains $_.Path }
if ($running) {
  Write-Host "[Tako Dev] Stopping previous Tako instances..." -ForegroundColor Yellow
  $running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 350
}

Write-Host "[Tako Dev] Building standalone tako.exe (Desktop + Daemon + DevTools)..." -ForegroundColor Cyan
& (Join-Path $PSScriptRoot "build-desktop-dev.ps1") -BundleConPTY:$BundleConPTY -OutputPath (Join-Path $root "tako.exe")

$takoHome = if ($env:TAKO_HOME -and $env:TAKO_HOME.Trim() -ne "") { $env:TAKO_HOME.Trim() } else { Join-Path $env:USERPROFILE ".tako" }
$daemonJsonPath = Join-Path $takoHome "daemon.json"
$daemonProcess = $null
$desktopProcess = $null
$viteProcess = $null
function Write-DevProcesses {
  if (-not $env:TAKO_DEV_PROCESS_FILE) { return }
  $manifest = @{
    daemonPid = if ($daemonProcess) { $daemonProcess.Id } else { $null }
    desktopPid = if ($desktopProcess) { $desktopProcess.Id } else { $null }
    vitePid = if ($viteProcess) { $viteProcess.Id } else { $null }
    daemonJsonPath = $daemonJsonPath
  }
  $temporary = "$($env:TAKO_DEV_PROCESS_FILE).tmp"
  $manifest | ConvertTo-Json -Compress | Set-Content -LiteralPath $temporary -Encoding UTF8
  Move-Item -LiteralPath $temporary -Destination $env:TAKO_DEV_PROCESS_FILE -Force
}
try {
Write-Host "[Tako Dev] Starting embedded Go ConPTY Daemon on 127.0.0.1:47821..." -ForegroundColor Cyan
$daemonProcess = Start-Process -FilePath "$root\tako.exe" -ArgumentList '--daemon' -WorkingDirectory $root -WindowStyle Hidden -PassThru
Write-DevProcesses
$daemonReady = $false
for ($i = 0; $i -lt 25; $i++) {
  Start-Sleep -Milliseconds 200
  if (Test-Path $daemonJsonPath) {
    try {
      $info = Get-Content $daemonJsonPath -Raw | ConvertFrom-Json
      $res = Invoke-WebRequest -Uri "http://$($info.addr)/api/v1/health" -Headers @{ Authorization = "Bearer $($info.local_token)" } -TimeoutSec 1 -UseBasicParsing
      if ($res.StatusCode -eq 200) {
        $daemonReady = $true
        Write-Host "[Tako Dev] Go ConPTY Daemon ready at http://$($info.addr)" -ForegroundColor Green
        break
      }
    } catch {}
  }
}
if (-not $daemonReady) {
  Write-Warning "[Tako Dev] Daemon did not report healthy within 5s — continuing anyway."
}

  Write-Host "[Tako Dev] Starting Vite HMR Server (http://127.0.0.1:5173) & opening tako.exe..." -ForegroundColor Green
  $previousDevUI = $env:TAKO_DEV_UI
  try {
    $env:TAKO_DEV_UI = '1'
    # This is the interactive GUI; only the headless daemon above starts hidden.
    $desktopProcess = Start-Process -FilePath "$root\tako.exe" -WorkingDirectory $root -PassThru -WindowStyle Normal
    Write-DevProcesses
  } finally {
    $env:TAKO_DEV_UI = $previousDevUI
  }

  $viteScript = Join-Path $root "apps\ui\node_modules\vite\bin\vite.js"
  $viteProcess = Start-Process -FilePath 'node' -ArgumentList @("`"$viteScript`"", '--host', '127.0.0.1') -WorkingDirectory (Join-Path $root 'apps\ui') -NoNewWindow -PassThru
  Write-DevProcesses
  $viteProcess.WaitForExit()
  if ($viteProcess.ExitCode -ne 0) { exit $viteProcess.ExitCode }
} finally {
  if ($desktopProcess -and -not $desktopProcess.HasExited) {
    Stop-Process -InputObject $desktopProcess -Force -ErrorAction SilentlyContinue
  }
  if ($viteProcess -and -not $viteProcess.HasExited) {
    Stop-Process -InputObject $viteProcess -Force -ErrorAction SilentlyContinue
  }
  if ($daemonProcess -and -not $daemonProcess.HasExited) {
    try {
      $info = Get-Content -LiteralPath $daemonJsonPath -Raw | ConvertFrom-Json
      if ($info.pid -eq $daemonProcess.Id -and $info.addr -match '^(127\.0\.0\.1|localhost):\d+$') {
        Invoke-WebRequest -Uri "http://$($info.addr)/api/v1/daemon/stop" -Method Post -Headers @{ Authorization = "Bearer $($info.local_token)" } -TimeoutSec 2 -UseBasicParsing | Out-Null
        $daemonProcess.WaitForExit(4000) | Out-Null
      }
    } catch {}
    if (-not $daemonProcess.HasExited) { Stop-Process -InputObject $daemonProcess -Force -ErrorAction SilentlyContinue }
  }
}
