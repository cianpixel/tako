param(
  [string]$Listen = $env:TAKO_HUB_LISTEN,
  [string]$Db = $env:TAKO_HUB_DB,
  [string]$TlsCert = $env:TAKO_HUB_TLS_CERT,
  [string]$TlsKey = $env:TAKO_HUB_TLS_KEY,
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$binary = Join-Path $root 'tako-hub.exe'
if ([string]::IsNullOrWhiteSpace($Listen)) { $Listen = '0.0.0.0:8088' }
if ([string]::IsNullOrWhiteSpace($Db)) { $Db = './tako-hub-data/hub.sqlite' }
if ([string]::IsNullOrWhiteSpace($TlsCert) -ne [string]::IsNullOrWhiteSpace($TlsKey)) {
  throw 'HTTPS requires both -TlsCert and -TlsKey.'
}

Push-Location $root
try {
  if (-not $SkipBuild) {
    & pnpm build:hub
    if ($LASTEXITCODE -ne 0) { throw "Hub build failed (exit $LASTEXITCODE)." }
  }
  if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
    throw 'Hub executable is missing. Run pnpm hub:start without -SkipBuild first.'
  }

  $hubArgs = @('--listen', $Listen, '--db', $Db)
  if (-not [string]::IsNullOrWhiteSpace($TlsCert)) {
    $hubArgs += @('--tls-cert', $TlsCert, '--tls-key', $TlsKey)
  }
  Write-Host "Starting Tako Hub on $Listen (database: $Db). Press Ctrl+C to stop."
  & $binary @hubArgs
  if ($LASTEXITCODE -ne 0) { throw "Hub exited with code $LASTEXITCODE." }
} finally {
  Pop-Location
}
