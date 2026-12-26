# Local fixtures only. Run in a new PowerShell process, with no model files or downloads.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$measure = Join-Path (Split-Path -Parent $PSScriptRoot) 'plan\Measure-Download.ps1'
$work = Join-Path ([IO.Path]::GetTempPath()) ('plan-테스트 ' + [guid]::NewGuid())
$originalSystem = $env:SystemRoot

function Get-Sha256Hex([string]$Path) {
    (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function New-Fixture([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, [Text.Encoding]::ASCII)
}

function Assert-Plan($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Get-Snapshot {
    @(Get-ChildItem -LiteralPath $work -Recurse -Force | Sort-Object FullName | ForEach-Object {
        if ($_.PSIsContainer) { $_.FullName }
        else { "$($_.FullName) $($_.LastWriteTimeUtc.Ticks) $(Get-Sha256Hex $_.FullName)" }
    }) -join '|'
}

function Read-Plan {
    $before = Get-Snapshot
    $json = & $measure -ManifestPath $list -TargetRoots @{ model = $target } -TempDownloadDir $cache -AsJson
    Assert-Plan ($before -eq (Get-Snapshot)) 'The check changed the test directory'
    Assert-Plan (-not $json.Contains($work)) 'Unexpected local path in the report'
    $json | ConvertFrom-Json
}

function Assert-Report([long]$Remaining, [string]$States, [string]$Targets) {
    $data = Read-Plan
    $parts = @($data.groups | ForEach-Object { $_.transfers })
    Assert-Plan ($data.totalBytes -eq 16 -and $data.remainingBytes -eq $Remaining) "Incorrect remaining size for $States"
    Assert-Plan (($parts.state -join ',') -eq $States) "Unexpected states: $($parts.state)"
    Assert-Plan (($data.groups.target -join ',') -eq $Targets) "Unexpected targets: $($data.groups.target)"
    Assert-Plan ($parts.Count -eq 4 -and $data.groups.Count -eq 3) 'Incorrect report shape'
}

try {
    $target = Join-Path $work 'local'
    $cache = Join-Path $work 'cache'
    $env:SystemRoot = Join-Path $work 'system'
    $system32 = Join-Path $env:SystemRoot 'System32'
    $engine = Join-Path $target 'engine'
    foreach ($path in @($target, $cache, $system32, $engine)) { $null = [IO.Directory]::CreateDirectory($path) }
    $list = Join-Path $work 'release.json'
    $marker = Join-Path $engine 'entry.exe'
    $curl = Join-Path $system32 'curl.exe'
    $zip = Join-Path $cache 'runtime.zip'
    $direct = Join-Path $target 'draft.gguf'
    $merged = Join-Path $target 'weights.gguf'
    $first = Join-Path $cache 'weights.part001'
    $last = Join-Path $cache 'weights.part002'
    $canonical = Join-Path $work 'expected'
    New-Fixture $canonical 'abcd'
    $short = Get-Sha256Hex $canonical
    New-Fixture $canonical 'abcdabcd'
    $long = Get-Sha256Hex $canonical
    $manifest = @{
        repo = 'test/plan'; tag = 'local'
        archives = @(@{
            target_root = 'model'; dest_subdir = 'engine'; check_file = 'entry.exe'
            asset = 'runtime.zip'; size = 4; sha256 = $short
        })
        files = @(
            @{
                target_root = 'model'; dest_rel = 'draft.gguf'; size = 4; sha256 = $short
                parts = @(@{ asset = 'draft.gguf'; size = 4; sha256 = $short })
            },
            @{
                target_root = 'model'; dest_rel = 'weights.gguf'; size = 8; sha256 = $long
                parts = @(
                    @{ asset = 'weights.part001'; size = 4; sha256 = $short },
                    @{ asset = 'weights.part002'; size = 4; sha256 = $short }
                )
            }
        )
    }
    New-Fixture $list ($manifest | ConvertTo-Json -Depth 6)
    Assert-Report 16 'missing,missing,missing,missing' 'missing,missing,missing'

    New-Fixture $zip 'abcd'
    New-Fixture "$direct.downloading" 'ab'
    New-Fixture $first 'abcd'
    New-Fixture $last 'a'
    New-Fixture "$merged.merging" 'abcdabcd'
    Assert-Report 8 'cached,restart,cached,restart' 'missing,missing,missing'
    New-Fixture $curl 'not an executable'
    Assert-Report 5 'cached,resume,cached,resume' 'missing,missing,missing'
    New-Fixture $marker 'not a content check'
    New-Fixture "$direct.downloading" 'abcd'
    New-Fixture $first '1234'
    New-Fixture $last 'aaaaa'
    New-Fixture $merged 'abcdzzzz'
    Assert-Report 12 'marker,restart,mismatch,mismatch' 'marker,missing,mismatch'

    New-Fixture $direct 'abcd'
    New-Fixture $merged 'abcdabcd'
    Assert-Report 0 'marker,verified,verified,verified' 'marker,verified,verified'
    [IO.File]::Delete($marker)
    New-Fixture $zip 'oops'
    New-Fixture $direct 'short'
    New-Fixture $first 'abcd'
    New-Fixture $last 'abcd'
    [IO.File]::Delete($merged)
    $null = [IO.Directory]::CreateDirectory($merged)
    Assert-Report 8 'mismatch,restart,cached,cached' 'missing,mismatch,unreadable'
    $manifest.files[0].dest_rel = '../escaped'
    New-Fixture $list ($manifest | ConvertTo-Json -Depth 6)
    $failed = $false
    try { $null = Read-Plan } catch { $failed = $true }
    Assert-Plan $failed 'Unexpected relative target was accepted'
    Write-Host 'PASS 7 cases with local fixtures'
} finally {
    $env:SystemRoot = $originalSystem
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
