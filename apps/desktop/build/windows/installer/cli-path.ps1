param(
  [Parameter(Mandatory = $true)][ValidateSet('Add', 'Remove')][string]$Action,
  [Parameter(Mandatory = $true)][string]$BinPath,
  [switch]$DryRun,
  [string]$CurrentPath
)
$ErrorActionPreference = 'Stop'
$key = $null
try {
  if (-not $DryRun) {
    $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\Session Manager\Environment', $true)
    if (-not $key) { throw 'Cannot open the system environment registry key.' }
    $CurrentPath = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  }
  $normalized = $BinPath.TrimEnd('\')
  $parts = @()
  if ($CurrentPath) {
    $parts = @($CurrentPath -split ';' | Where-Object { $_.Trim().TrimEnd('\') -ine $normalized })
  }
  if ($Action -eq 'Add') { $parts = @($BinPath) + $parts }
  $result = $parts -join ';'
  if ($DryRun) {
    Write-Output $result
  } else {
    $key.SetValue('Path', $result, [Microsoft.Win32.RegistryValueKind]::ExpandString)
  }
} finally {
  if ($key) { $key.Close() }
}
