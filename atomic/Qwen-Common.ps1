$qwenRoot = $PSScriptRoot
$qwenState = Join-Path $qwenRoot 'state'
$qwenServer = Join-Path $qwenRoot 'runtime\llama-server.exe'
$qwenModel = Join-Path $qwenRoot 'models\atomic.gguf'
$qwenQ8First = Join-Path $qwenRoot 'models\Q8_0\Qwen4-35B-A3B-Uncensored-Q8_0-00001-of-00002.gguf'
$qwenQ8Second = Join-Path $qwenRoot 'models\Q8_0\Qwen4-35B-A3B-Uncensored-Q8_0-00002-of-00002.gguf'
$qwenSelection = Join-Path $qwenState 'selected-quant.txt'
$qwenMarker = Join-Path $qwenState 'process.json'
$qwenPort = 18082
$qwenUrl = 'http://127.0.0.1:18082'

function Invoke-QwenLocked([scriptblock]$Action) {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $mutex = [Threading.Mutex]::new($false, "Local\AtomicChat-Qwen4-$sid")
    $held = $false
    try {
        try { $held = $mutex.WaitOne(530000) }
        catch [Threading.AbandonedMutexException] { $held = $true }
        if (-not $held) { throw '다른 실행기가 응답하지 않습니다. 잠시 뒤 다시 시도하세요.' }
        & $Action
    } finally {
        if ($held) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
}

function Get-QwenProcess {
    if (-not [IO.File]::Exists($qwenMarker)) { return }
    $saved = [IO.File]::ReadAllText($qwenMarker) | ConvertFrom-Json
    $process = Get-Process -Id ([int]$saved.pid) -ErrorAction SilentlyContinue
    if ($process -and $process.Path -ieq $qwenServer -and
        $process.StartTime.ToUniversalTime().Ticks.ToString() -eq $saved.startedTicks) {
        return $process
    }
}

function ConvertTo-QwenArgument([string]$Value) {
    if ($Value.Length -gt 0 -and $Value -notmatch '[\s"]') { return $Value }
    # Win32 command lines double backslashes before a quote or the closing delimiter.
    $body = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $body = [regex]::Replace($body, '(\\+)$', '$1$1')
    return '"' + $body + '"'
}

function Get-QwenJson([string]$Route) {
    $request = [Net.HttpWebRequest]::Create($qwenUrl + $Route)
    $request.Proxy = $null
    $request.Timeout = 1800
    $request.ReadWriteTimeout = 1800
    $request.AllowAutoRedirect = $false
    $response = $null
    try {
        $response = $request.GetResponse()
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        try { return ($reader.ReadToEnd() | ConvertFrom-Json) }
        finally { $reader.Dispose() }
    } catch [Net.WebException] {
        if ($_.Exception.Response) { $_.Exception.Response.Close() }
        return
    } finally {
        if ($response) { $response.Close() }
    }
}

function Assert-QwenListener([int]$ServerId) {
    $listener = @(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $qwenPort -State Listen -ErrorAction SilentlyContinue)
    if ($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $ServerId) {
        throw '채팅 포트의 소유 프로세스를 확인할 수 없습니다.'
    }
}

function Show-QwenError([string]$Message) {
    try { $null = (New-Object -ComObject WScript.Shell).Popup($Message, 0, 'AtomicChat Qwen4', 16) }
    catch { Write-Warning $Message }
}
