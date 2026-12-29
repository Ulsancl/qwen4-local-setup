[CmdletBinding()]
param(
    [string]$LocalAppDataRoot = $env:LOCALAPPDATA,
    [string]$CenterInstallDir = (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Qwen4-ControlCenter"),
    [string]$DocsLookupDir = (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "ChatGPT\로컬 모델\검색자료"),
    [string]$CodexIoRoot = (Join-Path $env:USERPROFILE "Tools\codex-io\v1.0.0"),
    [switch]$RegisterChromeIo,
    [switch]$SkipShortcuts,
    [switch]$KeepChunks
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Step([string]$Msg) {
    Write-Host "`n==> $Msg" -ForegroundColor Cyan
}

function Get-Sha256Hex([string]$FilePath) {
    return (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Invoke-FastDownload([string]$Url, [string]$DestPath, [long]$ExpectedSize = 0) {
    $destDir = Split-Path -Parent $DestPath
    if ($destDir -and -not (Test-Path -LiteralPath $destDir)) {
        $null = New-Item -ItemType Directory -Path $destDir -Force
    }
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    if (Test-Path -LiteralPath $curl) {
        $curlArgs = @('-fL', '--retry', '5', '--retry-delay', '3')
        if ((Test-Path -LiteralPath $DestPath) -and $ExpectedSize -gt 0) {
            $cur = (Get-Item -LiteralPath $DestPath).Length
            if ($cur -gt 0 -and $cur -lt $ExpectedSize) {
                $curlArgs += @('-C', '-')
            } elseif ($cur -ge $ExpectedSize) {
                Remove-Item -LiteralPath $DestPath -Force
            }
        }
        $curlArgs += @('-o', $DestPath, $Url)
        & $curl @curlArgs
        if ($LASTEXITCODE -ne 0) {
            throw "다운로드 실패 (curl exit $LASTEXITCODE): $Url"
        }
    } else {
        Invoke-WebRequest -Uri $Url -OutFile $DestPath -UseBasicParsing
    }
}

function Test-ModelRange {
    param([IO.FileStream]$Stream, [long]$Offset, $Part, [byte[]]$Buffer)
    $remaining = [long]$Part.size
    if ($remaining -le 0 -or $Stream.Length - $Offset -lt $remaining) { return $false }
    $Stream.Position = $Offset
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        while ($remaining -gt 0) {
            $count = [int][Math]::Min([long]$Buffer.Length, $remaining)
            $n = $Stream.Read($Buffer, 0, $count)
            if ($n -eq 0) { return $false }
            $null = $hash.TransformBlock($Buffer, 0, $n, $Buffer, 0)
            $remaining -= $n
        }
        $null = $hash.TransformFinalBlock($Buffer, 0, 0)
        return [BitConverter]::ToString($hash.Hash).Replace('-', '') -eq $Part.sha256
    } finally {
        $hash.Dispose()
    }
}

function Publish-ModelFile([string]$Source, [string]$Destination) {
    # Keep the previous file intact if verification or promotion fails.
    if ([IO.File]::Exists($Destination)) {
        $backup = "$Destination.backup.$([Guid]::NewGuid().ToString('N'))"
        [IO.File]::Replace($Source, $Destination, $backup)
        Write-Step "기존 파일 보관 위치 $backup"
    } else {
        [IO.File]::Move($Source, $Destination)
    }
}

function Test-SharedTools([string]$Root, [string]$Asset) {
    $required = @('agent\bin\node.exe', 'agent\qwen-code\app\cli-entry.js',
                  'coding-tools\python\python.exe', 'coding-tools\bin\qcheck.mjs')
    if ($Asset -eq 'qwen4-agent-tools.zip') {
        $required += @('agent\github\bin\gh.exe', 'coding-tools\bin\qcheck.cmd')
    }
    foreach ($rel in $required) {
        $target = Join-Path $Root $rel
        if (-not [IO.File]::Exists($target)) { return $false }
        if ((Get-Item -LiteralPath $target).Length -eq 0) {
            throw "공유 도구 파일이 비어 있습니다. 기존 파일을 보관한 뒤 다시 시도하세요. $rel"
        }
    }
    return $true
}

function Expand-MissingTools([string]$ZipPath, [string]$Root) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $base = [IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
    $zip = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        foreach ($entry in $zip.Entries) {
            if (-not $entry.Name) { continue }
            $rel = $entry.FullName.Replace('/', '\') -replace '^\.\\', ''
            # Never restore personal settings, accounts, logs or workspace state.
            if ($rel -notmatch '^(agent\\(bin|github\\bin|qwen-code\\app)|coding-tools)\\') { continue }
            if ($rel -match '(^|\\)\.\.?(\\|$)|:') { throw "잘못된 도구 경로 $rel" }
            $target = [IO.Path]::GetFullPath((Join-Path $base $rel))
            if (-not $target.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)) { throw "잘못된 도구 경로 $rel" }
            if ([IO.File]::Exists($target)) { continue }
            $directory = [IO.Path]::GetDirectoryName($target)
            $null = [IO.Directory]::CreateDirectory($directory)
            $temp = "$target.$([guid]::NewGuid().ToString('N')).tmp"
            try {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $temp, $false)
                [IO.File]::Move($temp, $target)
            } finally {
                if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
            }
        }
    } finally {
        $zip.Dispose()
    }
}

# OneDrive files may carry the reparse flag without being directory links.
function Test-InstallLink([string]$Path) {
    if (-not ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint)) { return $false }
    return [bool](Get-Item -LiteralPath $Path -Force).LinkType
}

function Expand-MissingRuntime([string]$ZipPath, [string]$Root) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $base = [IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
    $zip = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        foreach ($entry in $zip.Entries) {
            if (-not $entry.Name) { continue }
            $rel = $entry.FullName.Replace('/', '\') -replace '^\.\\', ''
            if ($rel -match '(^|\\)\.\.?(\\|$)|:|^\\') { throw "잘못된 압축 파일 경로 $rel" }
            $target = [IO.Path]::GetFullPath((Join-Path $base $rel))
            if (-not $target.StartsWith($base, [StringComparison]::OrdinalIgnoreCase)) { throw "잘못된 압축 파일 경로 $rel" }
            if ([IO.File]::Exists($target)) { continue }
            $dir = [IO.Path]::GetDirectoryName($target)
            for ($p = $dir; $p.Length -ge $base.Length - 1; $p = [IO.Path]::GetDirectoryName($p)) {
                if ([IO.Directory]::Exists($p) -and (Test-InstallLink $p)) {
                    throw "링크된 설치 경로 $p"
                }
                if ($p.TrimEnd('\') -eq $base.TrimEnd('\')) { break }
            }
            $null = [IO.Directory]::CreateDirectory($dir)
            $temp = Join-Path $dir ([IO.Path]::GetRandomFileName())
            try {
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $temp, $false)
                [IO.File]::Move($temp, $target)
            } finally {
                if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
            }
        }
    } finally {
        $zip.Dispose()
    }
}

function Test-ChromeHostPath([string]$ManifestPath) {
    if (-not [IO.File]::Exists($ManifestPath)) { return $false }
    try {
        $obj = [IO.File]::ReadAllText($ManifestPath) | ConvertFrom-Json -ErrorAction Stop
        $hostPath = $obj.path
        if ($hostPath -isnot [string] -or [string]::IsNullOrWhiteSpace($hostPath)) { return $false }
        # Chrome on Windows also accepts paths relative to the manifest.
        if (-not [IO.Path]::IsPathRooted($hostPath)) {
            $hostPath = Join-Path ([IO.Path]::GetDirectoryName($ManifestPath)) $hostPath
        }
        return [IO.File]::Exists($hostPath)
    } catch { return $false }
}

function Initialize-ChromeManifest([string]$ZipPath, [string]$Root) {
    $dist = Join-Path $Root 'chrome-io\dist'
    $manifestPath = Join-Path $dist 'com.local.chrome_io.json'
    if (Test-ChromeHostPath $manifestPath) { return }
    foreach ($item in @($Root, (Join-Path $Root 'chrome-io'), $dist, $manifestPath)) {
        if (Test-InstallLink $item) { throw "Linked Chrome IO path: $item" }
    }

    # Extraction can be interrupted before this step. Only repair an exact copy
    # of the template from the verified archive, never a user's edited JSON.
    $zip = [IO.Compression.ZipFile]::OpenRead($ZipPath)
    try {
        $templateHash = $null
        $hostPath = $null
        foreach ($entry in $zip.Entries) {
            $rel = $entry.FullName.Replace('\', '/') -replace '^\./', ''
            if ($rel -eq 'chrome-io/dist/com.local.chrome_io.json') {
                $stream = $entry.Open()
                try { $templateHash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
                finally { $stream.Dispose() }
            } elseif ($rel -match '^chrome-io/dist/chrome-io-host-[^/]+\.exe$') {
                $hostPath = [IO.Path]::GetFullPath((Join-Path $Root $rel))
            }
        }
    } finally { $zip.Dispose() }

    if (-not $templateHash) { throw 'Missing Chrome IO manifest in the archive.' }
    if ((Get-Sha256Hex $manifestPath) -ne $templateHash) {
        Write-Warning "Custom Chrome IO manifest preserved. Check its host path: $manifestPath"
        return
    }
    if (-not [IO.File]::Exists($hostPath) -or (Test-InstallLink $hostPath)) {
        throw 'Missing or linked Chrome IO host.'
    }
    $obj = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json -ErrorAction Stop
    $obj.path = $hostPath
    $temp = Join-Path $dist ([IO.Path]::GetRandomFileName())
    $backup = Join-Path $dist ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temp, ($obj | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
        if ((Get-Sha256Hex $manifestPath) -ne $templateHash) { throw 'Chrome IO manifest changed during setup.' }
        [IO.File]::Replace($temp, $manifestPath, $backup)
        [IO.File]::Delete($backup)
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Install-ReleaseItems {
    param(
        [Parameter(Mandatory)][string]$ManifestPath,
        [Parameter(Mandatory)][hashtable]$TargetRoots,
        [Parameter(Mandatory)][string]$TempDownloadDir,
        [switch]$KeepChunks
    )
    if (-not (Test-Path -LiteralPath $ManifestPath)) {
        throw "릴리스 매니페스트 파일을 찾을 수 없습니다: $ManifestPath"
    }
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $baseUrl = "https://github.com/$($manifest.repo)/releases/download/$($manifest.tag)"
    $null = New-Item -ItemType Directory -Path $TempDownloadDir -Force

    foreach ($arch in $manifest.archives) {
        $targetRoot = $TargetRoots[$arch.target_root]
        if (-not $targetRoot) { throw "알 수 없는 설치 대상 루트: $($arch.target_root)" }
        $destDir = if ($arch.dest_subdir) { Join-Path $targetRoot $arch.dest_subdir } else { $targetRoot }
        $markerFile = if ($arch.check_file) { Join-Path $destDir $arch.check_file } else { $null }
        $shared = $arch.asset -in @('qwen4-agent-tools.zip', 'mistral-shared-agent-tools.zip')
        $chrome = $arch.target_root -eq 'codex_io'
        $installed = if ($shared) { Test-SharedTools $destDir $arch.asset }
                     elseif ($chrome) {
                         (Test-Path -LiteralPath $markerFile -PathType Leaf) -and
                             (Test-ChromeHostPath (Join-Path $destDir 'chrome-io\dist\com.local.chrome_io.json'))
                     }
                     else { $markerFile -and (Test-Path -LiteralPath $markerFile) }
        if ($installed) {
            Write-Host "  [건너뜀] 이미 설치됨: $($arch.name) -> $destDir" -ForegroundColor DarkGray
            continue
        }
        $zipPath = Join-Path $TempDownloadDir $arch.asset
        $needDl = $true
        if (Test-Path -LiteralPath $zipPath) {
            if ((Get-Item -LiteralPath $zipPath).Length -eq [long]$arch.size -and (Get-Sha256Hex $zipPath) -eq $arch.sha256.ToLowerInvariant()) {
                $needDl = $false
            }
        }
        if ($needDl) {
            Write-Step "런타임 패키지 다운로드 중: $($arch.asset) ($([math]::Round($arch.size/1MB,1)) MB)"
            Invoke-FastDownload -Url "$baseUrl/$($arch.asset)" -DestPath $zipPath -ExpectedSize ([long]$arch.size)
            if ((Get-Sha256Hex $zipPath) -ne $arch.sha256.ToLowerInvariant()) {
                throw "SHA-256 검증 실패: $($arch.asset)"
            }
        }
        Write-Step "압축 해제 중: $($arch.asset) -> $destDir"
        $null = New-Item -ItemType Directory -Path $destDir -Force
        if ($shared) {
            Expand-MissingTools $zipPath $destDir
            if (-not (Test-SharedTools $destDir $arch.asset)) { throw "압축 파일에 필수 공유 도구가 없습니다. $($arch.asset)" }
        } else {
            Expand-MissingRuntime $zipPath $destDir
            if ($chrome) { Initialize-ChromeManifest $zipPath $destDir }
        }
        if (-not $KeepChunks) {
            Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
        }
    }

    foreach ($file in $manifest.files) {
        $targetRoot = $TargetRoots[$file.target_root]
        if (-not $targetRoot) { throw "알 수 없는 파일 대상 루트: $($file.target_root)" }
        $finalPath = Join-Path $targetRoot $file.dest_rel
        $finalDir = Split-Path -Parent $finalPath
        $null = New-Item -ItemType Directory -Path $finalDir -Force

        if (Test-Path -LiteralPath $finalPath) {
            $fi = Get-Item -LiteralPath $finalPath
            if ($fi.Length -eq [long]$file.size) {
                Write-Host "  [확인 중] 기존 파일 해시 검사: $($file.dest_rel)" -ForegroundColor Yellow
                if ((Get-Sha256Hex $finalPath) -eq $file.sha256.ToLowerInvariant()) {
                    Write-Host "  [건너뜀] 무결성 일치: $($file.dest_rel)" -ForegroundColor Green
                    continue
                }
            }
        }

        if ($file.parts.Count -eq 1 -and $file.parts[0].asset -eq (Split-Path -Leaf $finalPath)) {
            $part = $file.parts[0]
            $tmpOut = "$finalPath.downloading"
            Write-Step "모델 파일 다운로드 중: $($part.asset) ($([math]::Round($part.size/1MB,1)) MB)"
            Invoke-FastDownload -Url "$baseUrl/$($part.asset)" -DestPath $tmpOut -ExpectedSize ([long]$part.size)
            if ((Get-Item -LiteralPath $tmpOut).Length -ne [long]$file.size -or $part.sha256 -ne $file.sha256 -or (Get-Sha256Hex $tmpOut) -ne $file.sha256) {
                throw "SHA-256 검증 실패: $($part.asset)"
            }
            Publish-ModelFile $tmpOut $finalPath
        } else {
            Write-Step "대용량 분할 모델 다운로드 및 병합 시작: $($file.dest_rel) (총 $($file.parts.Count)개 파트, $([math]::Round($file.size/1GB,2)) GiB)"
            $mergeTmp = "$finalPath.merging"
            # The verified part hashes in the current manifest are the checkpoint.
            # Re-check complete ranges on disk, including those after a damaged part.
            [long]$expected = 0
            foreach ($part in $file.parts) {
                if ([long]$part.size -le 0 -or $part.sha256 -notmatch '^[0-9a-f]{64}$' -or
                    [IO.Path]::GetFileName($part.asset) -ne $part.asset -or $part.asset -in @('', '.', '..')) {
                    throw "분할 파일 정보가 잘못되었습니다."
                }
                $expected += [long]$part.size
            }
            if ($expected -le 0 -or $expected -ne [long]$file.size) { throw "파트 크기 합계가 모델 크기와 다릅니다." }
            if ((Test-Path -LiteralPath $mergeTmp) -and
                ((Get-Item -LiteralPath $mergeTmp).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "병합 임시 파일이 연결 파일입니다. 경로를 확인하세요."
            }
            $outStream = [IO.File]::Open($mergeTmp, 'OpenOrCreate', 'ReadWrite', 'None')
            [long]$offset = 0
            $buf = New-Object byte[] (8 * 1024 * 1024)
            try {
                $idx = 0
                foreach ($part in $file.parts) {
                    $idx++
                    $start = $offset
                    $offset += [long]$part.size
                    if (Test-ModelRange $outStream $start $part $buf) {
                        Write-Host "  -> [$idx/$($file.parts.Count)] 검증된 병합 구간 재사용" -ForegroundColor DarkGray
                        continue
                    }
                    $outStream.Position = $start
                    $partPath = Join-Path $TempDownloadDir $part.asset
                    $needPart = $true
                    if (Test-Path -LiteralPath $partPath) {
                        if ((Get-Item -LiteralPath $partPath).Length -eq [long]$part.size -and (Get-Sha256Hex $partPath) -eq $part.sha256.ToLowerInvariant()) {
                            $needPart = $false
                        }
                    }
                    if ($needPart) {
                        Write-Host "  -> [$idx/$($file.parts.Count)] 다운로드: $($part.asset) ($([math]::Round($part.size/1MB,1)) MB)" -ForegroundColor Cyan
                        Invoke-FastDownload -Url "$baseUrl/$($part.asset)" -DestPath $partPath -ExpectedSize ([long]$part.size)
                        $actualHash = Get-Sha256Hex $partPath
                        if ((Get-Item -LiteralPath $partPath).Length -ne [long]$part.size -or $actualHash -ne $part.sha256.ToLowerInvariant()) {
                            throw "파트 SHA-256 불일치 ($($part.asset)): expected=$($part.sha256), actual=$actualHash"
                        }
                    } else {
                        Write-Host "  -> [$idx/$($file.parts.Count)] 기존 파트 재사용: $($part.asset)" -ForegroundColor DarkGray
                    }
                    $inStream = [System.IO.File]::OpenRead($partPath)
                    try {
                        while (($read = $inStream.Read($buf, 0, $buf.Length)) -gt 0) {
                            $outStream.Write($buf, 0, $read)
                        }
                    } finally {
                        $inStream.Dispose()
                    }
                    if ($outStream.Position -ne $offset) { throw "파트 크기가 변경되었습니다." }
                    $outStream.Flush($true)
                    if (-not $KeepChunks) {
                        Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
                    }
                }
                $outStream.SetLength($expected)
                $outStream.Flush($true)
            } finally {
                $outStream.Dispose()
            }
            Write-Host "  -> 최종 병합 파일 SHA-256 검증 중..." -ForegroundColor Yellow
            $mergedHash = Get-Sha256Hex $mergeTmp
            if ($mergedHash -ne $file.sha256.ToLowerInvariant()) {
                throw "병합 파일 SHA-256 불일치 ($($file.dest_rel)): expected=$($file.sha256), actual=$mergedHash"
            }
            Publish-ModelFile $mergeTmp $finalPath
            Write-Host "  [완료] $($file.dest_rel)" -ForegroundColor Green
        }
    }
}

# These setup scripts also ship separately. Create missing files only.
function Copy-InitialTree([string]$Source, [string]$Destination) {
    if ((Test-InstallLink $Source) -or
        ([IO.Directory]::Exists($Destination) -and (Test-InstallLink $Destination))) {
        throw "링크된 설치 폴더를 확인하세요. $Destination"
    }
    $null = [IO.Directory]::CreateDirectory($Destination)
    foreach ($item in (Get-ChildItem -LiteralPath $Source -Force)) {
        if ($item.Name -in @('__pycache__', '.git') -or $item.Extension -in @('.pyc', '.pyo')) { continue }
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $item.LinkType) { throw "링크된 원본 파일 $($item.Name)" }
        $target = Join-Path $Destination $item.Name
        if ($item.PSIsContainer) {
            Copy-InitialTree $item.FullName $target
        } elseif (-not [IO.File]::Exists($target)) {
            $temp = Join-Path $Destination ([IO.Path]::GetRandomFileName())
            try {
                [IO.File]::Copy($item.FullName, $temp, $false)
                [IO.File]::Move($temp, $target)
            } finally {
                if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
            }
        }
    }
}

function Write-InitialText([string]$Path, [string]$Text) {
    if ([IO.File]::Exists($Path)) { return }
    $temp = Join-Path ([IO.Path]::GetDirectoryName($Path)) ([IO.Path]::GetRandomFileName())
    try {
        [IO.File]::WriteAllText($temp, $Text, [Text.UTF8Encoding]::new($false))
        [IO.File]::Move($temp, $Path)
    } finally {
        if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) }
    }
}

function Write-TemplatedFile {
    param(
        [Parameter(Mandatory)][string]$TemplatePath,
        [Parameter(Mandatory)][string]$DestPath,
        [Parameter(Mandatory)][hashtable]$Tokens
    )
    if ([IO.File]::Exists($DestPath)) { return }
    $raw = [System.IO.File]::ReadAllText($TemplatePath, [System.Text.Encoding]::UTF8)
    foreach ($k in $Tokens.Keys) {
        $raw = $raw.Replace($k, $Tokens[$k])
    }
    $parent = Split-Path -Parent $DestPath
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        $null = New-Item -ItemType Directory -Path $parent -Force
    }
    Write-InitialText $DestPath $raw
}

function New-DesktopShortcut {
    param(
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][string]$TargetPath,
        [string]$WorkingDirectory = (Split-Path -Parent $TargetPath),
        [string]$Arguments = '',
        [string]$IconLocation = ''
    )
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnkPath = Join-Path $desktop "$Name.lnk"
    if (Test-Path -LiteralPath $lnkPath) { return }
    $ws = New-Object -ComObject WScript.Shell
    $sc = $ws.CreateShortcut($lnkPath)
    $sc.TargetPath = $TargetPath
    $sc.WorkingDirectory = $WorkingDirectory
    if ($Arguments) { $sc.Arguments = $Arguments }
    if ($IconLocation) { $sc.IconLocation = $IconLocation }
    $sc.Save()
    Write-Host "  바탕화면 바로가기 생성: $lnkPath" -ForegroundColor Green
}

$atomicDir = Join-Path $LocalAppDataRoot 'AtomicChat-Qwen4'
$adapterDir = Join-Path $LocalAppDataRoot 'q4adapter'
$marketDeskDir = Join-Path $LocalAppDataRoot 'QwenMarketDesk'
$defaultWorkDir = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Qwen4 작업'
$modelsRoot = Split-Path -Parent $DocsLookupDir

Write-Step "Qwen4 로컬 모델 & Qwen Code 하네스 설치 시작"
Write-Host "  AtomicChat-Qwen4 : $atomicDir"
Write-Host "  LoRA 어댑터      : $adapterDir"
Write-Host "  제어센터         : $CenterInstallDir"
Write-Host "  Codex IO 도구    : $CodexIoRoot"

foreach ($d in @($atomicDir, $adapterDir, $marketDeskDir, $CenterInstallDir, $DocsLookupDir, $defaultWorkDir, $CodexIoRoot,
                 (Join-Path $atomicDir 'state'),
                 (Join-Path $atomicDir 'gufo\state'),
                 (Join-Path $atomicDir 'agent\github\account'),
                 (Join-Path $atomicDir 'agent\qwen-code\local-harness\state'))) {
    $null = New-Item -ItemType Directory -Path $d -Force
}

Write-Step "하네스, 스크립트, UI, LoRA 어댑터 및 제어센터 파일 복사 중..."
Copy-InitialTree (Join-Path $PSScriptRoot 'atomic') $atomicDir
Copy-InitialTree (Join-Path $PSScriptRoot 'q4adapter') $adapterDir
Copy-InitialTree (Join-Path $PSScriptRoot 'center') $CenterInstallDir

$chromeManifest = Join-Path $CodexIoRoot 'chrome-io\dist\com.local.chrome_io.json'
$manifestPath = Join-Path $PSScriptRoot 'release-manifest.json'
$tempDl = Join-Path $atomicDir 'state\download-cache'
Install-ReleaseItems -ManifestPath $manifestPath -TargetRoots @{
    'atomic'   = $atomicDir
    'codex_io' = $CodexIoRoot
} -TempDownloadDir $tempDl -KeepChunks:$KeepChunks

if (-not $KeepChunks -and (Test-Path -LiteralPath $tempDl)) {
    Remove-Item -LiteralPath $tempDl -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Step "현재 기기 사용자 경로에 맞게 설정 파일 생성 중..."
$tokens = @{
    '{{LOCALAPPDATA}}'       = $LocalAppDataRoot
    '{{LOCALAPPDATA_JSON}}'  = $LocalAppDataRoot.Replace('\', '\\')
    '{{LOCALAPPDATA_SLASH}}' = $LocalAppDataRoot.Replace('\', '/')
    '{{MODELS_ROOT}}'        = $modelsRoot
    '{{MODELS_ROOT_JSON}}'   = $modelsRoot.Replace('\', '\\')
    '{{MODELS_ROOT_SLASH}}'  = $modelsRoot.Replace('\', '/')
    '{{CODEX_IO_ROOT}}'      = $CodexIoRoot
    '{{CODEX_IO_ROOT_JSON}}' = $CodexIoRoot.Replace('\', '\\')
    '{{USERPROFILE}}'        = $env:USERPROFILE
    '{{USERPROFILE_JSON}}'   = $env:USERPROFILE.Replace('\', '\\')
}

Write-TemplatedFile -TemplatePath (Join-Path $atomicDir 'server.args.template') -DestPath (Join-Path $atomicDir 'server.args') -Tokens $tokens
Write-TemplatedFile -TemplatePath (Join-Path $atomicDir 'agent\qwen-code\state\settings.json.template') -DestPath (Join-Path $atomicDir 'agent\qwen-code\state\settings.json') -Tokens $tokens
Write-TemplatedFile -TemplatePath (Join-Path $atomicDir 'agent\github\qwen.gitconfig.template') -DestPath (Join-Path $atomicDir 'agent\github\qwen.gitconfig') -Tokens $tokens

if ($RegisterChromeIo) {
    if (Test-ChromeHostPath $chromeManifest) {
        $regKey = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.local.chrome_io'
        $null = New-Item -Path $regKey -Force
        Set-ItemProperty -Path $regKey -Name '(Default)' -Value $chromeManifest
        Write-Host "  Chrome IO Native Messaging 레지스트리 등록 완료" -ForegroundColor Green
    } else {
        Write-Warning "Chrome IO was not registered. Check the host path in $chromeManifest"
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $marketDeskDir 'project.txt'))) {
    Write-InitialText (Join-Path $marketDeskDir 'project.txt') $defaultWorkDir
}

if (-not $SkipShortcuts) {
    New-DesktopShortcut -Name 'Qwen4 제어센터' -TargetPath (Join-Path $CenterInstallDir 'QwenHub.exe') -WorkingDirectory $CenterInstallDir
}

Write-Host "`n[설치 완료] Qwen4 로컬 모델과 제어센터, Qwen Code 하네스가 모두 준비되었습니다!" -ForegroundColor Green
Write-Host "바탕화면의 'Qwen4 제어센터'를 실행해 터미널(YOLO/HIGH) 또는 로컬 웹 채팅을 시작하세요." -ForegroundColor White
