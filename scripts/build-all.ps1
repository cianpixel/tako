param(
  [switch]$SkipUI,
  [switch]$IncludeCLI,
  [switch]$SkipDesktop,
  [switch]$Installer,
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY,
  [switch]$Force,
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
$cliOutput = Join-Path $root 'output/cli/tako.exe'
$buildOutputs = @("$root\tako.exe", "$root\tako-desktop.exe", "$root\tako-cli.exe", $cliOutput, "$root\apps\desktop\build\bin\tako.exe")
$running = Get-Process -Name tako,tako-desktop,tako-cli -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $buildOutputs -contains $_.Path }
if ($Clean -and $running) {
  Write-Host "[Tako Build] Stopping running Tako processes..." -ForegroundColor Yellow
  $running | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 350
}

if ($Clean) {
  Write-Host "[Tako Build] Cleaning previous build outputs..." -ForegroundColor Yellow
  Remove-Item "$root\tako.exe", "$root\tako-desktop.exe", "$root\tako-cli.exe", $cliOutput -Force -ErrorAction SilentlyContinue
  $cleanBin = [IO.Path]::GetFullPath((Join-Path $root 'apps/desktop/build/bin'))
  $cleanUI = [IO.Path]::GetFullPath((Join-Path $root 'internal/uiembed/dist'))
  foreach ($target in @($cleanBin, $cleanUI)) {
    if (-not $target.StartsWith($root + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw "Clean target outside checkout: $target" }
  }
  Remove-Item -LiteralPath $cleanBin -Recurse -Force -ErrorAction SilentlyContinue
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
  $uiBuildArgs = @((Join-Path $PSScriptRoot 'build-ui.mjs'))
  if ($Force -or $Clean) { $uiBuildArgs += '--force' }
  & node @uiBuildArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if (-not $SkipDesktop) {
  $step++
  Write-Host "[$step/$totalSteps] Building Wails 3 desktop..." -ForegroundColor Cyan
  $installerOutput = ''
  if ($Installer) {
    $pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
    $arch = (& go env GOARCH).Trim()
    $installerOutput = Join-Path $distDir "Tako-$($pkg.version)-$arch-setup.exe"
  }
  & (Join-Path $PSScriptRoot "build-desktop.ps1") -BundleConPTY:$BundleConPTY -Installer:$Installer -Force:($Force -or $Clean) -NoticePath $noticeStage -InstallerOutputPath $installerOutput -OutputPath (Join-Path $root "tako.exe")

}

if ($IncludeCLI) {
  $step++
  Write-Host "[$step/$totalSteps] Building headless Tako command..." -ForegroundColor Cyan
  New-Item -ItemType Directory -Force (Split-Path $cliOutput) | Out-Null
  Get-Process -Name tako -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $cliOutput } | Stop-Process -Force
  $cliBuildArgs = @("build", "-trimpath", "-ldflags", "-s -w", "-o", $cliOutput)
  if ($BundleConPTY) { $cliBuildArgs += @("-tags", "bundled_conpty") }
  $cliBuildArgs += "./cmd/tako"
  & go @cliBuildArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host ""
Write-Host "Build completed successfully:" -ForegroundColor Green
$outputs = @()
if (-not $SkipDesktop) { $outputs += "$root\tako.exe" }
if ($IncludeCLI) { $outputs += $cliOutput }
foreach ($bin in $outputs) {
  if (Test-Path $bin) {
    $fi = Get-Item $bin
    $mb = [math]::Round($fi.Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $fi.Name, $mb) -ForegroundColor White
  }
}
if ($Installer) {
  $pkg = Get-Content "$root\package.json" -Raw | ConvertFrom-Json
  $ver = $pkg.version
  $arch = (& go env GOARCH).Trim()
  $nsisDst = Join-Path $distDir "Tako-$ver-$arch-setup.exe"
  if (Test-Path -LiteralPath $nsisDst) {
    $mb = [math]::Round((Get-Item $nsisDst).Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $nsisDst, $mb) -ForegroundColor Green
  }
  # The installer contains these notices; do not accumulate per-build copies.
  if ($noticeStage -and (Test-Path -LiteralPath $noticeStage)) {
    $resolvedNotices = [IO.Path]::GetFullPath($noticeStage)
    $noticePrefix = [IO.Path]::GetFullPath($distDir) + [IO.Path]::DirectorySeparatorChar + '.notices-'
    if (-not $resolvedNotices.StartsWith($noticePrefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected notice staging path.' }
    Remove-Item -LiteralPath $resolvedNotices -Recurse -Force
  }
}
if (-not $SkipDesktop) {
  Write-Host "Run .\tako.exe or 'pnpm dev' for live dev mode." -ForegroundColor DarkGray
} elseif ($IncludeCLI) {
  Write-Host "Run .\output\cli\tako.exe to start the web workspace." -ForegroundColor DarkGray
}
