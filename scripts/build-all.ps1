param(
  [switch]$SkipUI,
  [switch]$IncludeCLI,
  [switch]$SkipDesktop,
  [switch]$Installer,
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY,
  [switch]$Clean
)

$ErrorActionPreference = "Stop"
if ($SystemConPTY) { $BundleConPTY = $false }
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
if ($Installer -and $SkipDesktop) { throw "-Installer requires the desktop build." }

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;C:\Program Files (x86)\NSIS;C:\Program Files\NSIS;" + $env:PATH
$env:CGO_ENABLED = "0"

$desktopTags = "production"
if ($BundleConPTY) {
  $desktopTags += ",bundled_conpty"
  Write-Host "[Tako Build] ConPTY: bundled Microsoft runtime (default)" -ForegroundColor Cyan
} else {
  Write-Host "[Tako Build] ConPTY: Windows system runtime (no bundled runtime)" -ForegroundColor DarkGray
}

# Fail before stopping the running app if prerequisites or pins are invalid.
go run ./tools/deps verify
if ($LASTEXITCODE -ne 0) { throw "Dependency verification failed." }
if ($Installer) {
  $distDir = Join-Path $root "dist"
  New-Item -ItemType Directory -Force $distDir | Out-Null
  $noticeStage = Join-Path $distDir (".notices-" + [guid]::NewGuid().ToString("N"))
  $noticeArgs = @("run", "./tools/deps", "notices", "--output", $noticeStage, "--desktop")
  if ($BundleConPTY) { $noticeArgs += "--bundled" }
  & go @noticeArgs
  if ($LASTEXITCODE -ne 0) { throw "Third-party notice generation failed." }

}

# Release locks only on this checkout's build outputs.
$buildOutputs = @("$root\tako.exe", "$root\tako-desktop.exe", "$root\tako-cli.exe", "$root\apps\desktop\build\bin\tako.exe")
$running = Get-Process -Name tako,tako-desktop,tako-cli -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $buildOutputs -contains $_.Path }
if ($running) {
  Write-Host "[Tako Build] Stopping running Tako processes..." -ForegroundColor Yellow
  $running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 350
}

if ($Clean) {
  Write-Host "[Tako Build] Cleaning previous build outputs..." -ForegroundColor Yellow
  Remove-Item "$root\tako.exe", "$root\tako-desktop.exe", "$root\tako-cli.exe" -Force -ErrorAction SilentlyContinue
  Remove-Item "$root\apps\desktop\build\bin" -Recurse -Force -ErrorAction SilentlyContinue
  Get-ChildItem "$root\internal\uiembed\dist" -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -ne '.gitkeep' } |
    Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

$totalSteps = 0
if (-not $SkipUI) { $totalSteps++ }
if (-not $SkipDesktop) { $totalSteps++ }
if ($IncludeCLI) { $totalSteps++ }
$step = 0

if (-not $SkipUI) {
  $step++
  Write-Host "[$step/$totalSteps] Building @tako/ui frontend -> internal/uiembed/dist..." -ForegroundColor Cyan
  pnpm --filter @tako/ui build
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $SkipDesktop) {
  $step++
  Write-Host "[$step/$totalSteps] Building Wails 3 desktop..." -ForegroundColor Cyan
  & (Join-Path $PSScriptRoot "build-desktop.ps1") -BundleConPTY:$BundleConPTY -Installer:$Installer -NoticePath $noticeStage -OutputPath (Join-Path $root "tako.exe")

}

if ($IncludeCLI) {
  $step++
  Write-Host "[$step/$totalSteps] Building tako-cli.exe headless CLI..." -ForegroundColor Cyan
  $cliBuildArgs = @("build", "-trimpath", "-ldflags", "-s -w", "-o", "$root\tako-cli.exe")
  if ($BundleConPTY) { $cliBuildArgs += @("-tags", "bundled_conpty") }
  $cliBuildArgs += "./cmd/tako"
  & go @cliBuildArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host ""
Write-Host "Build completed successfully:" -ForegroundColor Green
$outputs = @()
if (-not $SkipDesktop) { $outputs += "$root\tako.exe" }
if ($IncludeCLI) { $outputs += "$root\tako-cli.exe" }
foreach ($bin in $outputs) {
  if (Test-Path $bin) {
    $fi = Get-Item $bin
    $mb = [math]::Round($fi.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $fi.Name, $mb) -ForegroundColor White
  }
}
if ($Installer) {
  $pkg = Get-Content "$root\package.json" -Raw | ConvertFrom-Json
  $ver = if ($pkg.version) { $pkg.version } else { "0.1.0" }
  $arch = (& go env GOARCH).Trim()
  $nsisSrc = Get-ChildItem "$root\apps\desktop\build\bin" -Filter "*-installer.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($nsisSrc) {
    $nsisDst = Join-Path $distDir "Tako-$ver-$arch-setup.exe"
    Move-Item -Path $nsisSrc.FullName -Destination $nsisDst -Force
    $mb = [math]::Round((Get-Item $nsisDst).Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $nsisDst, $mb) -ForegroundColor Green
  }

}
Write-Host "Run .\tako.exe or 'pnpm dev' for live dev mode." -ForegroundColor DarkGray
