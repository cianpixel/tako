param(
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY,
  [string]$OutputPath
)

$ErrorActionPreference = "Stop"
if ($SystemConPTY) { $BundleConPTY = $false }
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputPath) { $OutputPath = Join-Path $root "tako.exe" }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
$env:CGO_ENABLED = "0"

Push-Location (Join-Path $root "apps\desktop")
try {
  # Wails embeds the Windows icon, manifest and version information before compiling.
  # A plain go build skips those resources, leaving dev builds with a generic icon.
  $desktopTags = "debug,devtools,native_webview2loader"
  if ($BundleConPTY) { $desktopTags += ",bundled_conpty" }
  $wailsArgs = @("build", "-s", "-skipbindings", "-skipembedcreate", "-nosyncgomod", "-m", "-devtools", "-tags", $desktopTags, "-ldflags", "-w -s", "-o", "tako-dev.exe")
  $wailsCmd = Get-Command wails -ErrorAction SilentlyContinue
  if ($wailsCmd) {
    & $wailsCmd.Source @wailsArgs
  } else {
    # Use the project's pinned Wails version without requiring a global CLI install.
    $wailsVersion = (& go list -m -f '{{.Version}}' github.com/wailsapp/wails/v2).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $wailsVersion) { throw "Cannot resolve the project's Wails version." }
    & go run "github.com/wailsapp/wails/v2/cmd/wails@$wailsVersion" @wailsArgs
  }
  if ($LASTEXITCODE -ne 0) { throw "Desktop dev build failed (exit $LASTEXITCODE)." }
  Copy-Item -LiteralPath (Join-Path $root "apps\desktop\build\bin\tako-dev.exe") -Destination $OutputPath -Force
} finally {
  Pop-Location
}
