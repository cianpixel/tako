$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$architecture = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
if ($architecture -ne 'AMD64') {
    throw 'The published Tako installer requires Windows amd64.'
}

$headers = @{ 'User-Agent' = 'Tako-installer'; Accept = 'application/vnd.github+json' }
$release = Invoke-RestMethod -Uri 'https://api.github.com/repos/cianpixel/tako/releases/latest' -Headers $headers
if ($release.draft -or $release.prerelease -or $release.tag_name -cnotmatch '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') {
    throw 'The latest GitHub release is not a stable version.'
}
$version = $release.tag_name.Substring(1)
$name = "Tako-$version-amd64-setup.exe"
$assets = @($release.assets | Where-Object { $_.name -ceq $name })
if ($assets.Count -ne 1) { throw "The latest release does not contain $name." }
$asset = $assets[0]
$expectedUrl = "https://github.com/cianpixel/tako/releases/download/$($release.tag_name)/$name"
if ($asset.browser_download_url -cne $expectedUrl -or $asset.digest -notmatch '^sha256:[0-9a-fA-F]{64}$' -or
    $asset.size -le 0 -or $asset.size -gt 1GB) {
    throw 'The installer has no valid download URL, size, or SHA-256.'
}

$tempDir = Join-Path ([IO.Path]::GetTempPath()) ('tako-install-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tempDir | Out-Null
try {
    $installer = Join-Path $tempDir $name
    Write-Host "Downloading Tako $version..."
    Invoke-WebRequest -Uri $expectedUrl -Headers @{ 'User-Agent' = 'Tako-installer' } -OutFile $installer -UseBasicParsing
    $actualHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
    if ((Get-Item -LiteralPath $installer).Length -ne $asset.size -or
        $actualHash -ine $asset.digest.Substring(7)) {
        throw 'The installer failed SHA-256 or size verification.'
    }
    Write-Host 'Starting installation. Approve the Windows administrator prompt if requested.'
    $process = Start-Process -FilePath $installer -ArgumentList '/S' -Verb RunAs -WindowStyle Hidden -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "The installer exited with code $($process.ExitCode)." }
    Write-Host "Tako $version installed. Open Tako from the Start menu."
}
finally {
    Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
}
