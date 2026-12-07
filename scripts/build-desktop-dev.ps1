param(
  [switch]$BundleConPTY = $true,
  [switch]$SystemConPTY,
  [string]$OutputPath
)
$ErrorActionPreference = "Stop"
if ($SystemConPTY) { $BundleConPTY = $false }
& (Join-Path $PSScriptRoot "build-desktop.ps1") -BundleConPTY:$BundleConPTY -Dev -OutputPath $OutputPath
