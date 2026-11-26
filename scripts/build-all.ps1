$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;" + $env:PATH
$env:CGO_ENABLED = "0"

Write-Host "[1/3] Building @tako/ui frontend..." -ForegroundColor Cyan
pnpm --filter @tako/ui build

Write-Host "[2/3] Building tako.exe daemon & CLI..." -ForegroundColor Cyan
go build -o "$root\tako.exe" ./cmd/tako

Write-Host "[3/3] Building tako-desktop.exe native Windows app..." -ForegroundColor Cyan
Set-Location "$root\apps\desktop"
go build -tags "desktop,production,devtools,native_webview2loader" -ldflags "-w -s -H windowsgui" -o "$root\tako-desktop.exe" .
Set-Location $root

Write-Host "Done! Run .\tako-desktop.exe or 'pnpm dev' for live dev mode." -ForegroundColor Green
