param(
  [switch]$SkipUI
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;" + $env:PATH
$env:CGO_ENABLED = "0"

Get-Process -Name tako,tako-desktop -ErrorAction SilentlyContinue | Stop-Process -Force

if (-not $SkipUI) {
  Write-Host "[1/3] Building @tako/ui frontend..." -ForegroundColor Cyan
  pnpm --filter @tako/ui build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  Write-Host "[1/3] Skipping @tako/ui frontend build (-SkipUI)..." -ForegroundColor Yellow
}

Write-Host "[2/3] Building tako.exe daemon & CLI..." -ForegroundColor Cyan
go build -o "$root\tako.exe" ./cmd/tako
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "[3/3] Building tako-desktop.exe native Windows app (with icon)..." -ForegroundColor Cyan
Set-Location "$root\apps\desktop"
wails build -s -nosyncgomod
$ec = $LASTEXITCODE
Set-Location $root
if ($ec -ne 0) { exit $ec }

Copy-Item "$root\apps\desktop\build\bin\tako-desktop.exe" "$root\tako-desktop.exe" -Force
Write-Host "Done! Run .\tako-desktop.exe or 'npm run dev' for live dev mode." -ForegroundColor Green
