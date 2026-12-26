# Read-only counterpart of Install-ReleaseItems. Invoked in a child scope by Install.ps1.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ManifestPath,
    [Parameter(Mandatory)][hashtable]$TargetRoots,
    [Parameter(Mandatory)][string]$TempDownloadDir,
    [switch]$AsJson
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

function Get-TargetPath([string]$Root, [string]$Relative) {
    if (-not $Root -or -not $Relative -or $Relative -match '[:*?"<>|\x00-\x1F]' -or
        $Relative -match '(^[\\/]|(^|[\\/])\.{1,2}([\\/]|$))') {
        throw '잘못된 릴리스 경로입니다.'
    }
    return Join-Path $Root $Relative
}

function Get-LocalState([string]$Path, $Entry, [switch]$Marker) {
    try {
        if (-not (Test-Path -LiteralPath $Path)) { return 'missing' }
        # The installer skips a runtime based on its marker. This does not verify its content.
        if ($Marker) { return 'marker' }
        $local = Get-Item -LiteralPath $Path -Force
        if ($local.PSIsContainer) { return 'unreadable' }
        if ($local.Length -eq [long]$Entry.size -and
            (Get-Sha256Hex $Path) -eq $Entry.sha256) { return 'verified' }
        return 'mismatch'
    } catch { return 'unreadable' }
}

function Measure-Transfer($Entry, [string]$TargetState, [string]$LocalPath, [switch]$Direct) {
    $size = [long]$Entry.size
    $needed = $size
    $state = 'missing'
    if ($TargetState -in @('marker', 'verified')) {
        $state = $TargetState
        $needed = 0L
    } else {
        try {
            if (Test-Path -LiteralPath $LocalPath) {
                $cache = Get-Item -LiteralPath $LocalPath -Force
                if ($cache.PSIsContainer) { $state = 'unreadable' }
                elseif ($cache.Length -gt 0 -and $cache.Length -lt $size) {
                    if ($canResume) {
                        $state = 'resume'
                        $needed -= $cache.Length
                    } else { $state = 'restart' }
                } elseif ($Direct) {
                    # The single-file path restarts a complete .downloading file.
                    $state = 'restart'
                } elseif ($cache.Length -eq $size -and (Get-Sha256Hex $LocalPath) -eq $Entry.sha256) {
                    $state = 'cached'
                    $needed = 0L
                } elseif ($cache.Length -gt 0) { $state = 'mismatch' }
            }
        } catch { $state = 'unreadable' }
    }
    [pscustomobject]@{ asset = $Entry.asset; state = $state; remainingBytes = $needed }
}

$raw = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8
$manifest = $raw | ConvertFrom-Json
# Git on Windows may change line endings. Bind the report to the normalized release list.
$hasher = [System.Security.Cryptography.SHA256]::Create()
try {
    $bytes = [Text.Encoding]::UTF8.GetBytes($raw.Replace("`r`n", "`n"))
    $digest = [BitConverter]::ToString($hasher.ComputeHash($bytes)).Replace('-', '').ToLowerInvariant()
} finally { $hasher.Dispose() }
$canResume = $env:SystemRoot -and (Test-Path -LiteralPath (Join-Path $env:SystemRoot 'System32\curl.exe'))

$groups = @(
    foreach ($zip in $manifest.archives) {
        $root = $TargetRoots[$zip.target_root]
        if (-not $root) { throw '런타임 경로를 찾을 수 없습니다.' }
        if ($zip.dest_subdir) { $root = Get-TargetPath $root $zip.dest_subdir }
        $state = 'missing'
        if ($zip.check_file) {
            $marker = Get-TargetPath $root $zip.check_file
            $state = Get-LocalState $marker $zip -Marker
        }
        $cachePath = Get-TargetPath $TempDownloadDir $zip.asset
        [pscustomobject]@{
            target = $state
            transfers = @(Measure-Transfer $zip $state $cachePath)
        }
    }
    foreach ($file in $manifest.files) {
        $final = Get-TargetPath $TargetRoots[$file.target_root] $file.dest_rel
        $state = Get-LocalState $final $file
        $direct = $file.parts.Count -eq 1 -and $file.parts[0].asset -eq (Split-Path -Leaf $final)
        $transfers = @(
            foreach ($part in $file.parts) {
                $local = if ($direct) { "$final.downloading" } else { Get-TargetPath $TempDownloadDir $part.asset }
                Measure-Transfer $part $state $local -Direct:$direct
            }
        )
        [pscustomobject]@{ target = $state; transfers = $transfers }
    }
)
$total = 0L
$remaining = 0L
foreach ($entry in @($manifest.archives) + @($manifest.files)) { $total += [long]$entry.size }
foreach ($group in $groups) {
    foreach ($part in $group.transfers) { $remaining += [long]$part.remainingBytes }
}
if ($AsJson) {
    [pscustomobject]@{
        version = 1
        repo = $manifest.repo
        tag = $manifest.tag
        manifestSha256 = $digest
        checkedUtc = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        resumeSupported = $canResume
        totalBytes = $total
        remainingBytes = $remaining
        groups = $groups
    } | ConvertTo-Json -Depth 6
    return
}

$labels = @{
    marker = '설치 표식'; verified = '최종본 일치'; cached = '캐시 일치'; missing = '받을 파일'
    resume = '이어받기 예상'; restart = '처음부터'; mismatch = '불일치'; unreadable = '읽기 오류'
}
Write-Host "`n$($manifest.repo)  $($manifest.tag)  /  읽기 전용 점검" -ForegroundColor Cyan
foreach ($group in $groups) {
    if ($group.target -in @('mismatch', 'unreadable')) {
        Write-Host "  대상 파일 $($labels[$group.target])" -ForegroundColor Yellow
    }
    foreach ($part in $group.transfers) {
        Write-Host ('  {0,9:N2} MiB  {1}  {2}' -f ($part.remainingBytes / 1MB), $labels[$part.state], $part.asset)
    }
}
Write-Host ''
Write-Host ('예상 전송량 {0:N2} GiB  /  전체 {1:N2} GiB' -f ($remaining / 1GB), ($total / 1GB)) -ForegroundColor Cyan
Write-Host '압축 해제와 병합에 필요한 공간은 별도입니다. 설치 표식은 해시 검증을 뜻하지 않습니다.'
Write-Host '이어받기 지원 여부와 설치 시점의 파일 상태에 따라 실제 전송량은 달라집니다.'
