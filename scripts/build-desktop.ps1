param(
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY,
  [switch]$Dev,
  [switch]$Installer,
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
Push-Location $desktopDir
try {
  $wailsVersion = (& go list -m -f '{{.Version}}' github.com/wailsapp/wails/v3).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $wailsVersion) { throw "Cannot resolve pinned Wails 3 version." }
  $arch = (& go env GOARCH).Trim()
  $resource = Join-Path $desktopDir "wails_windows_$arch.syso"
  & go run "github.com/wailsapp/wails/v3/cmd/wails3@$wailsVersion" generate syso -arch $arch -icon build/windows/icon.ico -manifest build/windows/wails.exe.manifest -info build/windows/info.json -out $resource
  if ($LASTEXITCODE -ne 0) { throw "Wails 3 resource generation failed." }
  try {
    $tags = if ($Dev) { "dev" } else { "production" }
    if ($BundleConPTY) { $tags += ",bundled_conpty" }
    $binary = Join-Path $desktopDir "build/bin/tako.exe"
    New-Item -ItemType Directory -Force (Split-Path $binary) | Out-Null
    & go build -tags $tags -trimpath -ldflags "-s -w -H windowsgui" -o $binary .
    if ($LASTEXITCODE -ne 0) { throw "Wails 3 desktop build failed." }
    if ($binary -ne $OutputPath) { Copy-Item -LiteralPath $binary -Destination $OutputPath -Force }
  } finally {
    Remove-Item -LiteralPath $resource -Force -ErrorAction SilentlyContinue
  }
  if ($Installer) {
    if (-not $NoticePath) {
      $NoticePath = Join-Path $root ("dist/.notices-" + [guid]::NewGuid().ToString('N'))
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
    $pkg = Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json
    $values = @{Name='tako';ProductCompany='Cian';ProductName='Tako';ProductVersion=$pkg.version;ProductCopyright='Copyright (c) Cian'}
    foreach ($key in $values.Keys) { $tools = $tools.Replace("{{.$key}}", [string]$values[$key]) }
    if ($tools.Contains('{{')) { throw 'Unsupported Wails 3 installer template field.' }
    $installerDir = Join-Path $desktopDir "build/windows/installer"
    [IO.File]::WriteAllText((Join-Path $installerDir "wails_tools.nsh"), $tools)
    & go run "github.com/wailsapp/wails/v3/cmd/wails3@$wailsVersion" generate webview2bootstrapper -dir $installerDir
    if ($LASTEXITCODE -ne 0) { throw "WebView2 bootstrapper generation failed." }
    & makensis "/DARG_WAILS_$($arch.ToUpper())_BINARY=$binary" "/DNOTICE_DIR=$NoticePath" (Join-Path $installerDir "project.nsi")
    if ($LASTEXITCODE -ne 0) { throw "NSIS packaging failed." }
  }
} finally {
  Pop-Location
}
