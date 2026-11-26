$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;" + $env:PATH
$env:CGO_ENABLED = "0"
$env:WAILS_DEV_ALLOWED_HOSTS = "wails.localhost,wails.localhost:34115,localhost,localhost:34115,127.0.0.1,127.0.0.1:5173"

Write-Host "[Tako Dev] Building Go ConPTY Daemon (tako.exe)..." -ForegroundColor Cyan
go build -o "$root\tako.exe" ./cmd/tako

# Ensure daemon is running (or start it in background)
$daemonHealthy = $false
$daemonJsonPath = Join-Path $env:LOCALAPPDATA "tako\daemon.json"
if (Test-Path $daemonJsonPath) {
  try {
    $info = Get-Content $daemonJsonPath -Raw | ConvertFrom-Json
    $res = Invoke-WebRequest -Uri "http://$($info.addr)/api/v1/health" -Headers @{ Authorization = "Bearer $($info.local_token)" } -TimeoutSec 2 -UseBasicParsing
    if ($res.StatusCode -eq 200) {
      $daemonHealthy = $true
      Write-Host "[Tako Dev] Go ConPTY Daemon already running at http://$($info.addr)" -ForegroundColor Green
    }
  } catch {}
}

if (-not $daemonHealthy) {
  Write-Host "[Tako Dev] Starting Go ConPTY Daemon on 0.0.0.0:47821..." -ForegroundColor Cyan
  Start-Process -FilePath "$root\tako.exe" -ArgumentList 'daemon','start','--addr','0.0.0.0:47821' -WindowStyle Hidden
  Start-Sleep -Milliseconds 800
}

# Stop any previous desktop window instances so we open a single clean window
Get-Process | Where-Object { $_.ProcessName -match "tako-desktop|wails" } | Stop-Process -Force -ErrorAction SilentlyContinue

# Ensure the build uses -H windowsgui so no black console window pops up when launched
Write-Host "[Tako Dev] Building native Tako Desktop window (tako-desktop.exe with DevTools)..." -ForegroundColor Cyan
Set-Location "$root\apps\desktop"
go build -tags "desktop,production,devtools,native_webview2loader" -ldflags "-w -s -H windowsgui" -o "$root\tako-desktop.exe" .
Set-Location $root

# Launch tako-desktop.exe in an independent process as soon as Vite Dev Server (127.0.0.1:5173) responds
Write-Host "[Tako Dev] Starting Vite HMR Server (http://127.0.0.1:5173) & opening native Tako Desktop window..." -ForegroundColor Green
Start-Process -FilePath "$root\tako-desktop.exe" -WorkingDirectory $root

pnpm --filter @tako/ui dev --host 127.0.0.1
