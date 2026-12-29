# Windows PowerShell 5.1+, offline. Load functions only, never run setup or touch HKCU.
$ErrorActionPreference = 'Stop'
$installer = Join-Path (Split-Path $PSScriptRoot -Parent) 'Install.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($installer, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
foreach ($fn in $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
function Invoke-FastDownload { throw 'Unexpected download' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$work = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
try {
    $source = Join-Path $work 'source'
    $install = Join-Path $work "Kim's install"
    $manifest = 'chrome-io\dist\com.local.chrome_io.json'
    $exe = 'chrome-io\dist\chrome-io-host-1.exe'
    $marker = 'io-live\dist\codex-io.exe'
    foreach ($leaf in @($exe, $marker)) {
        $path = Join-Path $source $leaf
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        [IO.File]::WriteAllText($path, 'fixture')
    }
    $json = '{"name":"com.local.chrome_io","path":"missing.exe","allowed_origins":["mock"]}'
    [IO.File]::WriteAllText((Join-Path $source $manifest), $json)
    $zip = Join-Path $work 'codex-io.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($source, $zip)
    $archive = @{
        asset='codex-io.zip'; target_root='codex_io'; check_file=$marker
        size=(Get-Item -LiteralPath $zip).Length; sha256=(Get-Sha256Hex $zip)
    }
    $release = Join-Path $work 'release.json'
    [IO.File]::WriteAllText($release, (@{archives=@($archive); files=@()} | ConvertTo-Json -Depth 5))
    $options = @{ ManifestPath=$release; TargetRoots=@{codex_io=$install}; TempDownloadDir=$work; KeepChunks=$true }
    $config = Join-Path $install $manifest

    # Simulate interruption after unpacking the marker and the untouched template.
    Expand-MissingRuntime $zip $install
    Install-ReleaseItems @options
    $saved = [IO.File]::ReadAllText($config) | ConvertFrom-Json
    if ($saved.path -ne (Join-Path $install $exe) -or $saved.allowed_origins[0] -ne 'mock') {
        throw 'Resuming setup did not repair the packaged path and preserve settings.'
    }

    # Preserve a valid custom path even if the original ZIP has already been removed.
    $custom = Join-Path $work 'custom.exe'
    [IO.File]::WriteAllText($custom, 'fixture')
    $saved.path = $custom
    $userJson = $saved | ConvertTo-Json -Depth 5
    [IO.File]::WriteAllText($config, $userJson)
    [IO.File]::Move($zip, "$zip.saved")
    Install-ReleaseItems @options
    if ([IO.File]::ReadAllText($config) -cne $userJson) { throw 'Custom path was overwritten.' }

    # Even if the custom host is temporarily unavailable, never rewrite edited JSON.
    [IO.File]::Move("$zip.saved", $zip)
    [IO.File]::Delete($custom)
    Install-ReleaseItems @options
    if ([IO.File]::ReadAllText($config) -cne $userJson -or (Test-ChromeHostPath $config)) {
        throw 'Invalid custom path was overwritten or considered valid.'
    }

    # Marker alone is insufficient. A missing manifest and binary must be restored too.
    [IO.File]::Delete($config)
    [IO.File]::Delete((Join-Path $install $exe))
    Install-ReleaseItems @options
    if (-not (Test-ChromeHostPath $config)) { throw 'Partial installation was not repaired.' }
    Write-Host 'Chrome IO recovery tests passed.'
} finally {
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
