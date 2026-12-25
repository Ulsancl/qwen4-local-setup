[CmdletBinding()]
param([switch]$NoBrowser, [switch]$Stop)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = Join-Path $root 'agent\bin\node.exe'
$entry = Join-Path $PSScriptRoot 'gufo-chat.cjs'
$stateDir = Join-Path $PSScriptRoot 'state'
$marker = Join-Path $stateDir 'chat-process.json'
$url = 'http://127.0.0.1:18082'
$signature = 'atomic-qwen-gufo-chat'
$mutex = New-Object Threading.Mutex($false, 'Local\AtomicQwenGufoChat18082')
$locked = $false

function Get-ChatIdentity {
    if (-not [IO.File]::Exists($marker)) { return $null }
    $saved = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
    $proc = Get-Process -Id ([int]$saved.pid) -ErrorAction SilentlyContinue
    if ($proc -and $proc.Path -ieq $node -and
        $proc.StartTime.ToUniversalTime().Ticks.ToString() -eq $saved.startedTicks) { return $proc }
    return $null
}
function Test-ChatReady([int]$ExpectedId) {
    try {
        $status = Invoke-RestMethod "$url/__gufo_chat__/status" -TimeoutSec 2
        return $status.name -ceq $signature -and $status.pid -eq $ExpectedId -and $status.backendPort -eq 18086
    } catch { return $false }
}
function Get-BackendModel {
    $props = Invoke-RestMethod 'http://127.0.0.1:18086/props' -TimeoutSec 4
    if ($props.model_alias -cne 'atomic-qwen4') { throw 'The local Gufo Qwen backend is not ready.' }
}
try {
    try { $locked = $mutex.WaitOne(20000) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Timed out waiting for the local chat launcher.' }
    $owned = Get-ChatIdentity
    if ($Stop) {
        if ($owned) {
            $owned.Kill()
            if (-not $owned.WaitForExit(5000)) { throw 'The local chat process did not stop.' }
        }
        if ([IO.File]::Exists($marker)) { [IO.File]::Delete($marker) }
        return
    }
    Get-BackendModel
    if ($owned -and (Test-ChatReady $owned.Id)) { return "$url/" }
    if ($owned) { throw 'The running local chat process is not responding.' }
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 18082) {
        throw 'Local chat port 18082 is in use by another process.'
    }
    foreach ($file in @($node, $entry, (Join-Path $root 'ui\index.html'), (Join-Path $root 'ui-settings.json'))) {
        if (-not [IO.File]::Exists($file)) { throw "Required local chat file is missing: $file" }
    }
    $null = [IO.Directory]::CreateDirectory($stateDir)
    $proc = Start-Process -FilePath $node -ArgumentList ('"' + $entry + '"') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
    try {
        $stamp = $proc.StartTime.ToUniversalTime().Ticks.ToString()
        $timer = [Diagnostics.Stopwatch]::StartNew()
        while ($timer.Elapsed.TotalSeconds -lt 10) {
            $proc.Refresh()
            if ($proc.HasExited) { throw 'The local chat process exited before it began listening.' }
            if (Test-ChatReady $proc.Id) {
                [IO.File]::WriteAllText($marker, (@{pid=$proc.Id; startedTicks=$stamp} | ConvertTo-Json -Compress))
                return "$url/"
            }
            Start-Sleep -Milliseconds 120
        }
        throw 'The local chat process did not become ready.'
    } catch {
        if (-not $proc.HasExited) { $proc.Kill(); $null = $proc.WaitForExit(5000) }
        throw
    }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
