[CmdletBinding()]
param(
    [string]$LocalAppDataRoot = $env:LOCALAPPDATA,
    [string]$CenterInstallDir = (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Qwen4-ControlCenter"),
    [string]$DocsLookupDir = (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "ChatGPT\로컬 모델\검색자료"),
    [string]$CodexIoRoot = (Join-Path $env:USERPROFILE "Tools\codex-io\v1.0.0"),
    [switch]$RegisterChromeIo,
    [switch]$PlanOnly,
    [switch]$PlanJson,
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
        if ($markerFile -and (Test-Path -LiteralPath $markerFile)) {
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
        $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
        if (Test-Path -LiteralPath $tar) {
            & $tar -xf $zipPath -C $destDir
            if ($LASTEXITCODE -ne 0) { Expand-Archive -LiteralPath $zipPath -DestinationPath $destDir -Force }
        } else {
            Expand-Archive -LiteralPath $zipPath -DestinationPath $destDir -Force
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
            if ((Get-Sha256Hex $tmpOut) -ne $part.sha256.ToLowerInvariant()) {
                throw "SHA-256 검증 실패: $($part.asset)"
            }
            if (Test-Path -LiteralPath $finalPath) { Remove-Item -LiteralPath $finalPath -Force }
            Move-Item -LiteralPath $tmpOut -Destination $finalPath -Force
        } else {
            Write-Step "대용량 분할 모델 다운로드 및 병합 시작: $($file.dest_rel) (총 $($file.parts.Count)개 파트, $([math]::Round($file.size/1GB,2)) GiB)"
            $mergeTmp = "$finalPath.merging"
            if (Test-Path -LiteralPath $mergeTmp) { Remove-Item -LiteralPath $mergeTmp -Force }
            $outStream = [System.IO.File]::Open($mergeTmp, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
            $buf = New-Object byte[] (8 * 1024 * 1024)
            try {
                $idx = 0
                foreach ($part in $file.parts) {
                    $idx++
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
                        if ($actualHash -ne $part.sha256.ToLowerInvariant()) {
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
                    if (-not $KeepChunks) {
                        Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
                    }
                }
            } finally {
                $outStream.Dispose()
            }
            Write-Host "  -> 최종 병합 파일 SHA-256 검증 중..." -ForegroundColor Yellow
            $mergedHash = Get-Sha256Hex $mergeTmp
            if ($mergedHash -ne $file.sha256.ToLowerInvariant()) {
                throw "병합 파일 SHA-256 불일치 ($($file.dest_rel)): expected=$($file.sha256), actual=$mergedHash"
            }
            if (Test-Path -LiteralPath $finalPath) { Remove-Item -LiteralPath $finalPath -Force }
            Move-Item -LiteralPath $mergeTmp -Destination $finalPath -Force
            Write-Host "  [완료] $($file.dest_rel)" -ForegroundColor Green
        }
    }
}

function Write-TemplatedFile {
    param(
        [Parameter(Mandatory)][string]$TemplatePath,
        [Parameter(Mandatory)][string]$DestPath,
        [Parameter(Mandatory)][hashtable]$Tokens
    )
    $raw = [System.IO.File]::ReadAllText($TemplatePath, [System.Text.Encoding]::UTF8)
    foreach ($k in $Tokens.Keys) {
        $raw = $raw.Replace($k, $Tokens[$k])
    }
    $parent = Split-Path -Parent $DestPath
    if ($parent -and -not (Test-Path -LiteralPath $parent)) {
        $null = New-Item -ItemType Directory -Path $parent -Force
    }
    [System.IO.File]::WriteAllText($DestPath, $raw, [System.Text.UTF8Encoding]::new($false))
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

$manifestPath = Join-Path $PSScriptRoot 'release-manifest.json'
$tempDl = Join-Path $atomicDir 'state\download-cache'
$targetRoots = @{
    'atomic'   = $atomicDir
    'codex_io' = $CodexIoRoot
}
if ($PlanOnly -or $PlanJson) {
    & (Join-Path $PSScriptRoot 'plan\Measure-Download.ps1') -ManifestPath $manifestPath `
        -TargetRoots $targetRoots -TempDownloadDir $tempDl -AsJson:$PlanJson
    return
}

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
Copy-Item -Path (Join-Path $PSScriptRoot 'atomic\*') -Destination $atomicDir -Recurse -Force
Copy-Item -Path (Join-Path $PSScriptRoot 'q4adapter\*') -Destination $adapterDir -Recurse -Force
Copy-Item -Path (Join-Path $PSScriptRoot 'center\*') -Destination $CenterInstallDir -Recurse -Force

Install-ReleaseItems -ManifestPath $manifestPath -TargetRoots $targetRoots -TempDownloadDir $tempDl -KeepChunks:$KeepChunks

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

# Patch Chrome IO native messaging host manifest for this PC's username/path
$chromeManifest = Join-Path $CodexIoRoot 'chrome-io\dist\com.local.chrome_io.json'
if (Test-Path -LiteralPath $chromeManifest) {
    $hostExe = Get-ChildItem -LiteralPath (Join-Path $CodexIoRoot 'chrome-io\dist') -Filter 'chrome-io-host-*.exe' | Select-Object -First 1
    if ($hostExe) {
        $cmObj = Get-Content -LiteralPath $chromeManifest -Raw -Encoding UTF8 | ConvertFrom-Json
        $cmObj.path = $hostExe.FullName
        [System.IO.File]::WriteAllText($chromeManifest, ($cmObj | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))
        if ($RegisterChromeIo) {
            $regKey = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.local.chrome_io'
            $null = New-Item -Path $regKey -Force
            Set-ItemProperty -Path $regKey -Name '(Default)' -Value $chromeManifest
            Write-Host "  Chrome IO Native Messaging 레지스트리 등록 완료" -ForegroundColor Green
        }
    }
}

if (-not (Test-Path -LiteralPath (Join-Path $marketDeskDir 'project.txt'))) {
    [System.IO.File]::WriteAllText((Join-Path $marketDeskDir 'project.txt'), $defaultWorkDir, [System.Text.UTF8Encoding]::new($false))
}

if (-not $SkipShortcuts) {
    New-DesktopShortcut -Name 'Qwen4 제어센터' -TargetPath (Join-Path $CenterInstallDir 'QwenHub.exe') -WorkingDirectory $CenterInstallDir
}

Write-Host "`n[설치 완료] Qwen4 로컬 모델과 제어센터, Qwen Code 하네스가 모두 준비되었습니다!" -ForegroundColor Green
Write-Host "바탕화면의 'Qwen4 제어센터'를 실행해 터미널(YOLO/HIGH) 또는 로컬 웹 채팅을 시작하세요." -ForegroundColor White
