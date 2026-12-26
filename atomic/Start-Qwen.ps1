[CmdletBinding(DefaultParameterSetName='Start')]
param(
    [switch]$NoBrowser,
    [switch]$PassThru,
    [switch]$Vulkan,
    [Parameter(ParameterSetName='Start')][ValidateSet('Q4','Q8')][string]$Quant,
    [Parameter(Mandatory,ParameterSetName='Choose')][switch]$ChooseQuant
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Qwen-Common.ps1')

function Get-QwenSelection {
    if (-not [IO.File]::Exists($qwenSelection)) { return 'Q8' }
    $choice = [IO.File]::ReadAllText($qwenSelection).Trim()
    if ($choice -notin @('Q4','Q8')) { throw "저장된 모델 선택을 읽을 수 없습니다: $qwenSelection" }
    if ($choice -eq 'Q4' -and -not [IO.File]::Exists($qwenModel)) { return 'Q8' }
    return $choice
}

function Write-QwenState([string]$Path, [string]$Value) {
    $pending = "$Path.new"
    try {
        [IO.File]::WriteAllText($pending, $Value)
        if ([IO.File]::Exists($Path)) {
            [IO.File]::Replace($pending, $Path, [Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($pending, $Path)
        }
    } finally {
        if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
    }
}

function Assert-QwenFiles([string]$Choice) {
    $modelArgs = Join-Path $qwenRoot 'server.args'
    foreach ($file in @($qwenServer, $modelArgs)) {
        if (-not [IO.File]::Exists($file)) { throw "필요한 파일을 찾을 수 없습니다. $file" }
    }
    $weights = if ($Choice -eq 'Q8') {
        @{ $qwenQ8First = 44911526656L; $qwenQ8Second = 15081705184L }
    } else {
        @{ $qwenModel = 38576714016L }
    }
    foreach ($file in $weights.Keys) {
        if (-not [IO.File]::Exists($file) -or ([IO.FileInfo]$file).Length -ne $weights[$file]) {
            throw "$Choice 모델 파일의 설치가 완료되지 않았습니다. $file"
        }
    }
}

function Start-QwenWorker([string]$Choice) {
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if (@($listeners | Where-Object { $_.Port -eq $qwenPort }).Count) {
        throw "다른 프로세스가 포트 $qwenPort 를 사용하고 있습니다."
    }
    $model = if ($Choice -eq 'Q8') { $qwenQ8First } else { $qwenModel }
    $extra = @([IO.File]::ReadAllLines((Join-Path $qwenRoot 'server.args')) | Where-Object { $_.Trim() -and -not $_.TrimStart().StartsWith('#') })
    $serverArgv = @('--model', $model, '--host', '127.0.0.1', '--port', [string]$qwenPort, '--alias', 'atomic-qwen4') + $extra
    $serverLine = ($serverArgv | ForEach-Object { ConvertTo-QwenArgument $_ }) -join ' '
    $null = [IO.Directory]::CreateDirectory($qwenState)
    $startOptions = @{
        FilePath = $qwenServer
        ArgumentList = $serverLine
        WorkingDirectory = $qwenRoot
        WindowStyle = 'Hidden'
        PassThru = $true
        RedirectStandardOutput = (Join-Path $qwenState 'server.out.log')
        RedirectStandardError = (Join-Path $qwenState 'server.err.log')
    }
    $running = Start-Process @startOptions
    try {
        $saved = @{ pid = $running.Id; startedTicks = $running.StartTime.ToUniversalTime().Ticks.ToString() }
        Write-QwenState $qwenMarker ($saved | ConvertTo-Json -Compress)
    } catch {
        if (-not $running.HasExited) { $running.Kill(); $null = $running.WaitForExit(15000) }
        throw
    }
    return $running
}

function Wait-QwenReady($Server) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($timer.Elapsed.TotalSeconds -lt 240) {
        $Server.Refresh()
        if ($Server.HasExited) {
            $Server.WaitForExit()
            $exitLabel = if ($null -ne $Server.ExitCode) { ' (0x{0:X8})' -f $Server.ExitCode } else { '' }
            $errPath = Join-Path $qwenState 'server.err.log'
            $last = Get-Content -LiteralPath $errPath -Tail 6 -ErrorAction SilentlyContinue | Where-Object { $_.Trim() } | Select-Object -Last 1
            $detail = if ($exitLabel -eq ' (0xC0000135)') { '필수 Windows DLL을 불러오지 못했습니다.' } elseif ($last) { $last } else { 'Windows 이벤트 뷰어의 응용 프로그램 기록을 확인하세요.' }
            throw "모델 서버가 종료됐습니다$exitLabel. $detail"
        }
        $health = Get-QwenJson '/health'
        if ($health -and $health.status -eq 'ok') {
            Assert-QwenListener $Server.Id
            $props = Get-QwenJson '/props'
            if ($props -and $props.model_alias -eq 'atomic-qwen4') {
                if ($props.model_path -ieq $qwenModel) { return 'Q4' }
                if ($props.model_path -ieq $qwenQ8First) { return 'Q8' }
                throw "실행 중인 모델 경로를 확인할 수 없습니다. $($props.model_path)"
            }
        }
        Start-Sleep -Milliseconds 400
    }
    throw "모델 준비에 4분 이상 걸렸습니다. $qwenState\server.err.log 를 확인하세요."
}

function Assert-QwenIdle($Server) {
    Assert-QwenListener $Server.Id
    $slots = @(Get-QwenJson '/slots')
    if (-not $slots.Count -or @($slots | Where-Object { $null -eq $_.is_processing }).Count) {
        throw '모델 사용 상태를 확인하지 못했습니다. 잠시 뒤 다시 선택하세요.'
    }
    if (@($slots | Where-Object { $_.is_processing }).Count) {
        throw '모델이 답변을 생성하고 있습니다. 응답이 끝난 뒤 모델을 다시 선택하세요.'
    }
}

function Stop-QwenWorker($Server) {
    if (-not $Server.HasExited) {
        $owned = Get-QwenProcess
        if (-not $owned -or $owned.Id -ne $Server.Id -or $owned.StartTime -ne $Server.StartTime) {
            throw '모델 프로세스의 소유 정보를 확인하지 못했습니다.'
        }
        $Server.Kill()
        if (-not $Server.WaitForExit(15000)) { throw '모델 서버 종료 시간이 초과됐습니다.' }
    }
    if ([IO.File]::Exists($qwenMarker)) { [IO.File]::Delete($qwenMarker) }
}

function Start-QwenChecked([string]$Choice) {
    $worker = Start-QwenWorker $Choice
    try {
        if ((Wait-QwenReady $worker) -ne $Choice) { throw "$Choice 서버의 모델 경로가 예상과 다릅니다." }
        return $worker
    } catch {
        Stop-QwenWorker $worker
        throw
    }
}

function Open-QwenModel([string]$Requested) {
    $stopGufo = Join-Path $qwenRoot 'gufo\Stop-GufoIfOwned.ps1'
    if ([IO.File]::Exists($stopGufo)) { & $stopGufo -OnlyIfIdle }
    $saved = Get-QwenSelection
    $target = if ($Requested) { $Requested.ToUpperInvariant() } else { $saved }
    $existing = Get-QwenProcess
    $previous = $saved
    if ($existing) {
        $previous = Wait-QwenReady $existing
        if ($previous -eq $target) {
            if ($saved -ne $target) { Write-QwenState $qwenSelection $target }
            return $existing
        }
        Assert-QwenFiles $target
        Assert-QwenIdle $existing
        Stop-QwenWorker $existing
    }
    $running = $null
    try {
        if (-not $existing) { Assert-QwenFiles $target }
        $running = Start-QwenChecked $target
        if ($saved -ne $target) { Write-QwenState $qwenSelection $target }
    } catch {
        $failure = $_.Exception.Message
        if ($running) {
            Assert-QwenIdle $running
            Stop-QwenWorker $running
        }
        $restore = if ($existing -and $previous -ne $target -and ($previous -eq 'Q8' -or [IO.File]::Exists($qwenModel))) { $previous }
        if (-not $restore) { throw }
        try {
            Assert-QwenFiles $restore
            $null = Start-QwenChecked $restore
            if ($saved -ne $restore) { Write-QwenState $qwenSelection $restore }
        } catch {
            throw "$target 실행 실패: $failure. $restore 복구 실패: $($_.Exception.Message)"
        }
        throw "$target 실행 실패: $failure. $restore 모델을 다시 시작했습니다."
    }
    return $running
}

function Stop-FlashForQwen {
    $flashDir = Join-Path $env:LOCALAPPDATA 'AtomicChat-FlashNext'
    $flashInfo = Join-Path $flashDir 'state\process.json'
    if (-not [IO.File]::Exists($flashInfo)) { return $false }
    $identity = [IO.File]::ReadAllText($flashInfo) | ConvertFrom-Json
    $flash = Get-Process -Id ([int]$identity.pid) -ErrorAction SilentlyContinue
    if (-not $flash -or $flash.Path -ine $qwenServer -or $flash.StartTime.ToUniversalTime().Ticks.ToString() -ne $identity.startedTicks) { return $false }
    & (Join-Path $flashDir 'Switch-FlashNext.ps1') -Mode StopFlash -NoBrowser | Out-Null
    return $true
}

function Open-DefaultGufo {
    $gufoRoot = Join-Path $qwenRoot 'gufo'
    $previous = Get-QwenProcess
    $oldQuant = $null
    if ($previous) {
        $oldQuant = Wait-QwenReady $previous
        Assert-QwenIdle $previous
    }
    $restoreVulkan = $false
    $gufo = $null
    try {
        if ($previous) {
            Stop-QwenWorker $previous
            $restoreVulkan = $true
        }
        $gufo = & (Join-Path $gufoRoot 'Start-GufoServer.ps1') -PassThru
        & (Join-Path $gufoRoot 'Start-GufoChat.ps1') | Out-Null
        if ((Get-QwenSelection) -ne 'Q8') { Write-QwenState $qwenSelection 'Q8' }
        return [pscustomobject]@{ Engine = 'Gufo'; Quant = 'Q8'; Id = $gufo.Id; ApiUrl = 'http://127.0.0.1:18086/v1'; ChatUrl = $qwenUrl }
    } catch {
        $failure = $_
        if ($gufo.Created -or $restoreVulkan) {
            & (Join-Path $gufoRoot 'Stop-GufoIfOwned.ps1') -OnlyIfIdle
            if ($restoreVulkan -and ($oldQuant -eq 'Q8' -or [IO.File]::Exists($qwenModel))) { $null = Start-QwenChecked $oldQuant }
        }
        throw $failure
    }
}

try {
    if ($ChooseQuant) { $Quant = 'Q8' }
    $server = Invoke-QwenLocked {
        $target = if ($Quant) { $Quant.ToUpperInvariant() } else { Get-QwenSelection }
        # A fresh Gufo installation may not contain the separate Vulkan weights.
        # Check before stopping a working engine. Reusing a ready worker does
        # not require reloading its model from disk.
        if ($Vulkan -or $target -ne 'Q8') {
            $current = Get-QwenProcess
            if (-not $current -or (Wait-QwenReady $current) -ne $target) {
                Assert-QwenFiles $target
            }
        }
        $restoreFlash = Stop-FlashForQwen
        try {
            if ($target -eq 'Q8' -and -not $Vulkan) { return Open-DefaultGufo }
            $worker = Open-QwenModel $target
            [pscustomobject]@{ Engine = 'Vulkan'; Quant = $target; Id = $worker.Id; ApiUrl = "$qwenUrl/v1"; ChatUrl = $qwenUrl }
        } catch {
            $failure = $_
            if ($restoreFlash) { & (Join-Path $env:LOCALAPPDATA 'AtomicChat-FlashNext\Switch-FlashNext.ps1') -Mode Flash -NoBrowser | Out-Null }
            throw $failure
        }
    }
    if (-not $NoBrowser) {
        $edge = $null
        foreach ($basePath in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
            if (-not $basePath) { continue }
            $candidate = Join-Path $basePath 'Microsoft\Edge\Application\msedge.exe'
            if ([IO.File]::Exists($candidate)) { $edge = $candidate; break }
        }
        if (-not $edge) { throw "Edge를 찾을 수 없습니다. 브라우저에서 새 비공개 창을 열고 $qwenUrl 에 접속하세요." }
        Start-Process -FilePath $edge -ArgumentList @('-inprivate', '--new-window', $qwenUrl) -WindowStyle Normal
    }
    if ($PassThru) { return $server }
    Write-Output "Ready $($server.ChatUrl) ($($server.Engine), PID $($server.Id))"
} catch {
    if (-not $NoBrowser) { Show-QwenError $_.Exception.Message }
    throw
}
