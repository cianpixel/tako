param(
  [switch]$SkipUI,
  [switch]$IncludeCLI,
  [switch]$SkipDesktop,
  [switch]$Installer,
  [switch]$MSI,
  [switch]$Release,
  [switch]$Clean
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$env:PATH = "C:\Program Files\Go\bin;$HOME\go\bin;C:\Program Files (x86)\NSIS;C:\Program Files\NSIS;C:\Program Files\WiX Toolset v6.0\bin;C:\Program Files\WiX Toolset v5.0\bin;C:\Program Files\WiX Toolset v4.0\bin;$HOME\.dotnet\tools;" + $env:PATH
$env:CGO_ENABLED = "0"

# Stop running binaries cleanly so Windows releases executable file locks
$running = Get-Process -Name tako,tako-desktop,tako-cli -ErrorAction SilentlyContinue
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
  $wailsCmd = Get-Command wails -ErrorAction SilentlyContinue
  Set-Location "$root\apps\desktop"
  try {
    if ($wailsCmd) {
      $wailsArgs = @("build", "-s", "-nosyncgomod", "-trimpath", "-ldflags", "-s -w")
      if ($Installer) {
        Write-Host "[$step/$totalSteps] Building tako.exe + Windows NSIS Installer..." -ForegroundColor Cyan
        $wailsArgs += "-nsis"
      } else {
        Write-Host "[$step/$totalSteps] Building tako.exe (standalone Windows app + daemon)..." -ForegroundColor Cyan
      }
      & $wailsCmd.Source @wailsArgs
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      Copy-Item "$root\apps\desktop\build\bin\tako.exe" "$root\tako.exe" -Force
    } else {
      if ($Installer) {
        Write-Error "wails CLI not found in PATH — install Wails v2 to build the NSIS installer."
        exit 1
      }
      Write-Host "[$step/$totalSteps] wails CLI not found; building tako.exe directly with go build..." -ForegroundColor Yellow
      go build -tags "desktop,production,native_webview2loader" -trimpath -ldflags "-s -w -H windowsgui" -o "$root\tako.exe" .
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
  } finally {
    Set-Location $root
  }
}

if ($IncludeCLI) {
  $step++
  Write-Host "[$step/$totalSteps] Building tako-cli.exe headless CLI..." -ForegroundColor Cyan
  go build -trimpath -ldflags "-s -w" -o "$root\tako-cli.exe" ./cmd/tako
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
if ($Installer -or $MSI -or $Release) {
  $pkg = Get-Content "$root\package.json" -Raw | ConvertFrom-Json
  $ver = if ($pkg.version) { $pkg.version } else { "0.1.0" }
  $distDir = Join-Path $root "dist"
  New-Item -ItemType Directory -Force $distDir | Out-Null
}
if ($Installer) {
  $nsisSrc = Get-ChildItem "$root\apps\desktop\build\bin" -Filter "*-installer.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($nsisSrc) {
    $nsisDst = Join-Path $distDir "Tako-$ver-amd64-setup.exe"
    Move-Item -Path $nsisSrc.FullName -Destination $nsisDst -Force
    $mb = [math]::Round((Get-Item $nsisDst).Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $nsisDst, $mb) -ForegroundColor Green
  }
}
if ($MSI -and (Test-Path "$root\tako.exe")) {
  $wixCmd = Get-Command wix -ErrorAction SilentlyContinue
  if (-not $wixCmd) {
    Write-Warning "WiX CLI (wix.exe) not found. Install with: winget install -e --id WiXToolset.WiXCLI"
  } else {
    $msiPath = Join-Path $distDir "Tako-$ver-amd64.msi"
    $wxsPath = Join-Path $root "apps\desktop\build\windows\installer\tako.wxs"
    $icoPath = Join-Path $root "apps\desktop\build\windows\icon.ico"
    Write-Host "[Tako Build] Building Windows MSI installer ($msiPath)..." -ForegroundColor Cyan
    & $wixCmd.Source build $wxsPath -ext WixToolset.UI.wixext -pdbtype none -arch x64 -d "ProductVersion=$ver" -d "BinPath=$root\tako.exe" -d "IconPath=$icoPath" -o $msiPath
    if ($LASTEXITCODE -ne 0) {
      Write-Host "Hint: If using WiX UI extension for the first time, run: wix extension add -g WixToolset.UI.wixext" -ForegroundColor Yellow
      exit $LASTEXITCODE
    }
    Remove-Item (Join-Path $distDir "*.wixpdb") -Force -ErrorAction SilentlyContinue
    $msiMb = [math]::Round((Get-Item $msiPath).Length / 1MB, 2)
    Write-Host ("  - {0} ({1} MB)" -f $msiPath, $msiMb) -ForegroundColor Green
  }
}
if ($Release -and (Test-Path "$root\tako.exe")) {
  $zipPath = Join-Path $distDir "Tako-$ver-amd64-portable.zip"
  Remove-Item $zipPath -Force -ErrorAction SilentlyContinue
  Compress-Archive -Path "$root\tako.exe" -DestinationPath $zipPath -CompressionLevel Optimal
  $zipMb = [math]::Round((Get-Item $zipPath).Length / 1MB, 2)
  Write-Host ("  - {0} ({1} MB)" -f $zipPath, $zipMb) -ForegroundColor Green
}
Write-Host "Run .\tako.exe or 'pnpm dev' for live dev mode." -ForegroundColor DarkGray
