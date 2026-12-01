param([switch]$BundleConPTY)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;" + $env:PATH
$env:CGO_ENABLED = "0"
$env:WAILS_DEV_ALLOWED_HOSTS = "wails.localhost,wails.localhost:34115,localhost,localhost:34115,127.0.0.1,127.0.0.1:5173"

# Stop previous Tako instances cleanly before rebuilding
$running = Get-Process | Where-Object { $_.ProcessName -match "^(tako|tako-desktop|wails)$" }
if ($running) {
  Write-Host "[Tako Dev] Stopping previous Tako instances..." -ForegroundColor Yellow
  $running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 350
}

Write-Host "[Tako Dev] Building standalone tako.exe (Desktop + Daemon + DevTools)..." -ForegroundColor Cyan
Set-Location "$root\apps\desktop"
$desktopTags = "desktop,production,debug,devtools,native_webview2loader"
if ($BundleConPTY) { $desktopTags += ",bundled_conpty" }
go build -tags $desktopTags -ldflags "-w -s -H windowsgui" -o "$root\tako.exe" .
$ec = $LASTEXITCODE
Set-Location $root
if ($ec -ne 0) { exit $ec }

Write-Host "[Tako Dev] Starting embedded Go ConPTY Daemon on 127.0.0.1:47821..." -ForegroundColor Cyan
Start-Process -FilePath "$root\tako.exe" -ArgumentList '--daemon' -WorkingDirectory $root -WindowStyle Hidden

$takoHome = if ($env:TAKO_HOME -and $env:TAKO_HOME.Trim() -ne "") { $env:TAKO_HOME.Trim() } else { Join-Path $env:USERPROFILE ".tako" }
$daemonJsonPath = Join-Path $takoHome "daemon.json"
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
Start-Process -FilePath "$root\tako.exe" -WorkingDirectory $root

pnpm --filter @tako/ui dev --host 127.0.0.1
