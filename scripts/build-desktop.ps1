param(
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY,
  [switch]$Dev,
  [switch]$Installer,
  [switch]$Force,
  [string]$InstallerOutputPath,
  [string]$NoticePath,
  [string]$OutputPath
)
$ErrorActionPreference = "Stop"
if ($SystemConPTY) { $BundleConPTY = $false }
$root = Split-Path -Parent $PSScriptRoot
$desktopDir = Join-Path $root "apps/desktop"
if (-not $OutputPath) { $OutputPath = Join-Path $root "tako.exe" }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$env:CGO_ENABLED = "0"
$env:PATH = "C:\Program Files (x86)\NSIS;C:\Program Files\NSIS;" + $env:PATH
$cacheDir = Join-Path $root 'output/build-cache'
$ownedNotices = $null
New-Item -ItemType Directory -Force $cacheDir | Out-Null
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
if ($pkg.version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' -or
    @($pkg.version.Split('.') | Where-Object { [double]$_ -gt 65535 }).Count) {
  throw 'Invalid version in root package.json: expected X.Y.Z with each component 0-65535.'
}
# Keep the checked-in metadata free of a second application version.
$windowsInfo = Get-Content (Join-Path $desktopDir 'build/windows/info.json') -Raw | ConvertFrom-Json
$windowsInfo | Add-Member -NotePropertyName fixed -NotePropertyValue @{file_version=$pkg.version;product_version=$pkg.version} -Force
foreach ($translation in $windowsInfo.info.PSObject.Properties) {
  $translation.Value | Add-Member -NotePropertyName ProductVersion -NotePropertyValue $pkg.version -Force
  $translation.Value | Add-Member -NotePropertyName FileVersion -NotePropertyValue $pkg.version -Force
}
$generatedInfo = Join-Path $cacheDir 'windows-info.json'
$infoJson = $windowsInfo | ConvertTo-Json -Depth 10
if (-not (Test-Path -LiteralPath $generatedInfo) -or [IO.File]::ReadAllText($generatedInfo) -ne $infoJson) {
  [IO.File]::WriteAllText($generatedInfo, $infoJson, (New-Object Text.UTF8Encoding($false)))
}
function Test-BuildCache($stamp, $key, $artifact) {
  if ($Force -or -not (Test-Path -LiteralPath $stamp) -or -not (Test-Path -LiteralPath $artifact)) { return $false }
  try {
    $saved = Get-Content -LiteralPath $stamp -Raw | ConvertFrom-Json
    return $saved.key -eq $key -and $saved.hash -eq (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash
  } catch { return $false }
}
function Save-BuildCache($stamp, $key, $artifact) {
  @{key=$key;hash=(Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash} | ConvertTo-Json -Compress | Set-Content -LiteralPath $stamp
}
Push-Location $desktopDir
try {
  $wailsVersion = (& go list -m -f '{{.Version}}' github.com/wailsapp/wails/v3).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $wailsVersion) { throw "Cannot resolve pinned Wails 3 version." }
  $arch = (& go env GOARCH).Trim()
  $resource = Join-Path $desktopDir "wails_windows_$arch.syso"
  $cachedResource = Join-Path $cacheDir "windows-$arch.syso"
  $resourceStamp = Join-Path $cacheDir "windows-$arch.json"
  $resourceInputs = @('build/windows/icon.ico','build/windows/wails.exe.manifest',$generatedInfo,'go.mod','go.sum', (Join-Path $PSScriptRoot 'build-desktop.ps1'))
  $resourceKey = "$wailsVersion/$arch/" + (($resourceInputs | ForEach-Object { (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash }) -join '/')
  if (-not (Test-BuildCache $resourceStamp $resourceKey $cachedResource)) {
    & go run "github.com/wailsapp/wails/v3/cmd/wails3@$wailsVersion" generate syso -arch $arch -icon build/windows/icon.ico -manifest build/windows/wails.exe.manifest -info $generatedInfo -out $cachedResource
    if ($LASTEXITCODE -ne 0) { throw "Wails 3 resource generation failed." }
    Save-BuildCache $resourceStamp $resourceKey $cachedResource
  } else { Write-Host '[Tako Build] Windows resources unchanged; using cache.' -ForegroundColor DarkGray }
  Copy-Item -LiteralPath $cachedResource -Destination $resource -Force
  try {
    $tags = if ($Dev) { "dev" } else { "production" }
    if ($BundleConPTY) { $tags += ",bundled_conpty" }
    $binary = Join-Path $desktopDir "build/bin/tako.exe"
    New-Item -ItemType Directory -Force (Split-Path $binary) | Out-Null
    & go build -tags $tags -trimpath -ldflags "-s -w -H windowsgui" -o $binary .
    if ($LASTEXITCODE -ne 0) { throw "Wails 3 desktop build failed." }
    if ($binary -ne $OutputPath) {
      New-Item -ItemType Directory -Force (Split-Path $OutputPath) | Out-Null
      if (-not (Test-Path -LiteralPath $OutputPath) -or (Get-FileHash -LiteralPath $binary).Hash -ne (Get-FileHash -LiteralPath $OutputPath).Hash) {
        # Release locks only at publication, after a successful build. An
        # unchanged build keeps the running app and its daemon/PTYs alive.
        $outputName = [IO.Path]::GetFileNameWithoutExtension($OutputPath)
        $lockedOutput = Get-Process -Name $outputName -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -eq $OutputPath }
        if ($lockedOutput) {
          Write-Host "[Tako Build] Releasing output lock: $OutputPath" -ForegroundColor Yellow
          $lockedOutput | Stop-Process -Force -ErrorAction Stop
          Start-Sleep -Milliseconds 200
        }
        Copy-Item -LiteralPath $binary -Destination $OutputPath -Force
      }
    }
  } finally {
    Remove-Item -LiteralPath $resource -Force -ErrorAction SilentlyContinue
  }
  if ($Installer) {
    if (-not $NoticePath) {
      $NoticePath = Join-Path $root ("dist/.notices-" + [guid]::NewGuid().ToString('N'))
      $ownedNotices = $NoticePath
      Push-Location $root
      try {
        $noticeArgs = @('run','./tools/deps','notices','--output',$NoticePath,'--desktop')
        if ($BundleConPTY) { $noticeArgs += '--bundled' }
        & go @noticeArgs
        if ($LASTEXITCODE -ne 0) { throw 'Notice generation failed.' }
      } finally { Pop-Location }
    }
    $moduleDir = (& go list -m -f '{{.Dir}}' github.com/wailsapp/wails/v3).Trim()
    $template = Join-Path $moduleDir "internal/commands/updatable_build_assets/windows/nsis/wails_tools.nsh.tmpl"
    $tools = [IO.File]::ReadAllText($template)
    # Tako currently registers no file associations or custom URL protocols.
    $tools = [regex]::Replace($tools, '(?s)\{\{range \.(FileAssociations|Protocols)\}\}.*?\{\{end\}\}', '')
    $values = @{Name='Tako';ProductCompany='Cian';ProductName='Tako';ProductVersion=$pkg.version;ProductCopyright='Copyright (c) Cian'}
    foreach ($key in $values.Keys) { $tools = $tools.Replace("{{.$key}}", [string]$values[$key]) }
    if ($tools.Contains('{{')) { throw 'Unsupported Wails 3 installer template field.' }
    $installerDir = Join-Path $desktopDir "build/windows/installer"
    [IO.File]::WriteAllText((Join-Path $installerDir "wails_tools.nsh"), $tools)
    $bootstrapper = Join-Path $installerDir 'MicrosoftEdgeWebview2Setup.exe'
    $bootstrapStamp = Join-Path $cacheDir 'webview2-bootstrapper.json'
    if (-not (Test-BuildCache $bootstrapStamp $wailsVersion $bootstrapper)) {
      & go run "github.com/wailsapp/wails/v3/cmd/wails3@$wailsVersion" generate webview2bootstrapper -dir $installerDir
      if ($LASTEXITCODE -ne 0) { throw "WebView2 bootstrapper generation failed." }
      Save-BuildCache $bootstrapStamp $wailsVersion $bootstrapper
    } else { Write-Host '[Tako Build] Reusing verified WebView2 bootstrapper.' -ForegroundColor DarkGray }
    if (-not $InstallerOutputPath) { $InstallerOutputPath = Join-Path $desktopDir "build/bin/tako-$arch-installer.exe" }
    $cliDir = Join-Path $cacheDir "installer-cli-$arch"
    New-Item -ItemType Directory -Force $cliDir | Out-Null
    $cliBinary = Join-Path $cliDir 'tako.exe'
    Push-Location $root
    try {
      $cliArgs = @('build', '-trimpath', '-ldflags', '-s -w', '-o', $cliBinary)
      if ($BundleConPTY) { $cliArgs += @('-tags', 'bundled_conpty') }
      $cliArgs += './cmd/tako'
      & go @cliArgs
      if ($LASTEXITCODE -ne 0) { throw 'CLI build for installer failed.' }
    } finally { Pop-Location }
    $InstallerOutputPath = [IO.Path]::GetFullPath($InstallerOutputPath)
    New-Item -ItemType Directory -Force (Split-Path $InstallerOutputPath) | Out-Null
    $nsisVersion = (& makensis /VERSION | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve NSIS version.' }
    $installerInputs = @($binary, $cliBinary, $bootstrapper, (Join-Path $installerDir 'project.nsi'), (Join-Path $installerDir 'cli-path.ps1'), (Join-Path $installerDir 'wails_tools.nsh'), (Join-Path $desktopDir 'build/windows/icon.ico'))
    $installerKey = "$wailsVersion/$arch/$nsisVersion/" + (($installerInputs | ForEach-Object { (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash }) -join '/')
    $noticeFiles = Get-ChildItem -LiteralPath $NoticePath -Recurse -File | Sort-Object FullName
    foreach ($file in $noticeFiles) {
      $installerKey += '/' + $file.FullName.Substring(([IO.Path]::GetFullPath($NoticePath)).Length) + ':' + (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    }
    $installerStamp = Join-Path $cacheDir "installer-$arch.json"
    if (-not (Test-BuildCache $installerStamp $installerKey $InstallerOutputPath)) {
      & makensis "/DARG_WAILS_$($arch.ToUpper())_BINARY=$binary" "/DTAKO_CLI_BINARY=$cliBinary" "/DTAKO_CLI_PATH_SCRIPT=$(Join-Path $installerDir 'cli-path.ps1')" "/DNOTICE_DIR=$NoticePath" "/DTAKO_INSTALLER_OUTPUT=$InstallerOutputPath" (Join-Path $installerDir "project.nsi")
      if ($LASTEXITCODE -ne 0) { throw "NSIS packaging failed." }
      Save-BuildCache $installerStamp $installerKey $InstallerOutputPath
    } else { Write-Host '[Tako Build] Installer unchanged; reusing verified package.' -ForegroundColor DarkGray }
  }
} finally {
  Pop-Location
  if ($ownedNotices -and (Test-Path -LiteralPath $ownedNotices)) {
    $resolvedNotices = [IO.Path]::GetFullPath($ownedNotices)
    $noticePrefix = [IO.Path]::GetFullPath((Join-Path $root 'dist')) + [IO.Path]::DirectorySeparatorChar + '.notices-'
    if (-not $resolvedNotices.StartsWith($noticePrefix, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unexpected notice staging path.' }
    Remove-Item -LiteralPath $resolvedNotices -Recurse -Force
  }
}
