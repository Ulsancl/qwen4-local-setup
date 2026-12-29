[CmdletBinding()]
param(
    [string]$Executable = (Join-Path $PSScriptRoot 'q4-8060s-1224\gufo.exe'),
    [string]$Model = (Join-Path (Split-Path $PSScriptRoot -Parent) 'models\Unbound-v1.3-Q8_0\Qwen4-35B-A3B-Unbound-Q8_0-00001-of-00002.gguf'),
    [string]$StateDir = (Join-Path $PSScriptRoot 'state'),
    [int]$Port = 18086,
    [switch]$PassThru
)
$ErrorActionPreference = 'Stop'
$exePath = (Get-Item -LiteralPath $Executable).FullName
$modelPath = (Get-Item -LiteralPath $Model).FullName
$null = [IO.Directory]::CreateDirectory($StateDir)
$marker = Join-Path $StateDir 'process.json'
$localUrl = "http://127.0.0.1:$Port"
$listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
$upgrading = $false
if (@($listeners | Where-Object Port -eq $Port).Count) {
    if (Test-Path -LiteralPath $marker) {
        $identity = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
        $server = Get-Process -Id $identity.pid -ErrorAction SilentlyContinue
        if ($server -and $server.Path -eq $exePath -and $server.StartTime.ToUniversalTime().Ticks.ToString() -eq $identity.startedTicks) {
            if ($identity.model -isnot [string] -or $identity.model -ine $modelPath -or
                ($identity.port -isnot [int] -and $identity.port -isnot [long]) -or $identity.port -ne $Port) {
                throw 'Different running model or port. No change was made.'
            }
            $models = Invoke-RestMethod "$localUrl/v1/models" -TimeoutSec 5
            if ($models.data.id -contains 'atomic-qwen4') {
                if ($identity.context -eq 1048576 -and $identity.windowProfile -eq 'q4-full-v1') {
                    if ($PassThru) { return [pscustomobject]@{Id=$server.Id; Created=$false} }
                    return "Ready $localUrl (PID $($server.Id))"
                }
                # Upgrade only our previously recorded, idle Qwen4 instance when explicitly opened.
                $standardState = Join-Path $PSScriptRoot 'state'
                if ($Port -ne 18086 -or $identity.model -ine $modelPath -or $identity.port -ne $Port -or
                    $identity.context -ne 921600 -or $StateDir -ine $standardState -or
                    $exePath -ine (Join-Path $PSScriptRoot 'q4-8060s-1224\gufo.exe')) {
                    throw 'Different running server. No change was made.'
                }
                $slotsNow = @(Invoke-RestMethod "$localUrl/slots" -TimeoutSec 4 -MaximumRedirection 0 | ForEach-Object {$_})
                if (!$slotsNow.Count -or @($slotsNow | Where-Object {$_.is_processing -ne $false -or $_.n_ctx -ne 921600}).Count) {
                    throw 'Wait for the current Qwen request to finish before opening the new profile.'
                }
                $stampBefore = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
                if ($stampBefore.pid -ne $server.Id -or $stampBefore.startedTicks -ne $identity.startedTicks){throw 'Server changed during launch.'}
                & (Join-Path $PSScriptRoot 'Stop-GufoIfOwned.ps1') -OnlyIfIdle
                $upgrading = $true
            }
        }
    }
    if (!$upgrading) { throw "Port $Port is occupied." }
}
$draftPath = Join-Path $PSScriptRoot 'draft\Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf'
$outLog = Join-Path $StateDir 'server.out.log'
$errLog = Join-Path $StateDir 'server.err.log'
$cachePath = Join-Path $PSScriptRoot 'continuation-cache-q4-8060s-v1'
$options = @(
    'serve', '--host', '127.0.0.1', '--port', $Port, 'llm', '--model', ('"' + $modelPath + '"'),
    '--served-model-name', 'atomic-qwen4', '--context', '1048576', '--sessions', '1',
    '--speculative', 'dflash2', '--dflash-model', ('"' + $draftPath + '"'), '--think', 'on', '--reasoning-effort', 'high', '--reasoning-budget', '-1', '--max-tokens', '-1',
    '--max-request-bytes', '134217728', '--max-output-bytes', '1073741824', '--temperature', '0.7',
    '--top-k', '20', '--top-p', '0.90', '--min-p', '0', '--presence-penalty', '0', '--repeat-penalty', '1',
    # Use available system RAM and give space back under pressure. Disk cap stays 16 GiB.
    '--cache-ram-bytes', '0', '--cache-ram-reserve-bytes', '6442450944',
    '--cache-disk', ('"' + $cachePath + '"'), '--cache-disk-bytes', '17179869184'
)
# Register only verified coding profiles on the normal local Unbound server.
# Keep the server default on stock; terminal and Model Desk select per request.
$unboundV13 = Join-Path (Split-Path $PSScriptRoot -Parent) 'models\Unbound-v1.3-Q8_0\Qwen4-35B-A3B-Unbound-Q8_0-00001-of-00002.gguf'
if ($Port -eq 18086 -and $modelPath -ieq $unboundV13 -and $exePath -ieq (Join-Path $PSScriptRoot 'q4-8060s-1224\gufo.exe')) {
    $profileRoot = Join-Path $env:LOCALAPPDATA 'q4adapter'
    $known = [ordered]@{
        'Unbound-code-agent-r16-s025.gguf'='E1C880DED00D9D0B9676F1CA110798D05FBFDC05953989BFF64FFFFE1C6637BD'
        'Unbound-v13-code-agent-v2-r32.gguf'='1DB229C10C0EAF6AA362C323B7DAD45B887F5BC5860EA19D5903630326D27D02'
        'Unbound-v13-code-agent-v3-main-r64.gguf'='CFF2725C5F0B96C8B241B5D99E93E88161AAC41E75817CA2CCEEE1C9FBCACEEC'
        'Unbound-v13-code-agent-v3-focus-r64.gguf'='F3D17CCE9438D2D93437DF6F9E1118F9979AA7C2A7F36F98C8286F9D4A01FA31'
    }
    $files = @()
    foreach ($leaf in $known.Keys) {
        $filename = Join-Path $profileRoot $leaf
        if (![IO.File]::Exists($filename) -or $filename.Contains(',') -or
            (Get-Item -LiteralPath $filename).Length -gt 4MB) { continue }
        try {
            if (([IO.File]::GetAttributes($filename) -band [IO.FileAttributes]::ReparsePoint) -or
                ([IO.File]::GetAttributes($profileRoot) -band [IO.FileAttributes]::ReparsePoint)) { continue }
            $digest = [Security.Cryptography.SHA256]::Create()
            try {
                $hash = [BitConverter]::ToString($digest.ComputeHash([IO.File]::ReadAllBytes($filename))).Replace('-','')
            } finally { $digest.Dispose() }
            if ($hash -ceq $known[$leaf]) { $files += $filename }
        } catch { Write-Warning ("Skipping unavailable Qwen adapter: " + $leaf) }
    }
    if ($files.Count -gt 0) {
        $options += @('--lora', ('"' + ($files -join ',') + '"'), '--lora-init-without-apply')
    }
}
$visionFile = Join-Path $PSScriptRoot 'vision\mmproj-Qwen4-35B-A3B-BF16.gguf'
if (Test-Path -LiteralPath $visionFile -PathType Leaf) {
    $options += @('--mmproj', ('"' + $visionFile + '"'))
}

# Qwen4-only gfx1151 build. The legacy PLE and MTP switches do not apply to this engine.
$server = Start-Process -FilePath $exePath -ArgumentList $options -WorkingDirectory (Split-Path -Parent $exePath) -PassThru -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog
$stamp = $server.StartTime.ToUniversalTime().Ticks.ToString()
$timer = [Diagnostics.Stopwatch]::StartNew()
try {
    while ($timer.Elapsed.TotalMinutes -lt 6) {
        $server.Refresh()
        if ($server.HasExited) {
            $details = (Get-Content -LiteralPath $errLog -Tail 10 -ErrorAction SilentlyContinue) -join ' '
            throw "Gufo exited ($($server.ExitCode)). $details"
        }
        try { $models = Invoke-RestMethod "$localUrl/v1/models" -TimeoutSec 2 -ErrorAction Stop } catch { $models = $null }
        if ($models -and $models.data.id -contains 'atomic-qwen4') {
            $identity = @{pid=$server.Id; startedTicks=$stamp; port=$Port; model=$modelPath; context=1048576; windowProfile='q4-full-v1'}
            [IO.File]::WriteAllText($marker, ($identity | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
            if ($PassThru) { return [pscustomobject]@{Id=$server.Id; Created=$true} }
            return "Ready $localUrl (PID $($server.Id))"
        }
        Start-Sleep -Milliseconds 300
    }
    throw 'Gufo did not become ready in six minutes.'
} catch {
    if (-not $server.HasExited) { $server.Kill(); $null=$server.WaitForExit(15000) }
    throw
}
