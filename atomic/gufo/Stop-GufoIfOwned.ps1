param([switch]$OnlyIfIdle)
$ErrorActionPreference = 'Stop'
$marker = Join-Path $PSScriptRoot 'state\process.json'
if (-not (Test-Path -LiteralPath $marker)) {
    & (Join-Path $PSScriptRoot 'Stop-GufoChat.ps1')
    return
}
$identity = [IO.File]::ReadAllText($marker) | ConvertFrom-Json
$worker = Get-Process -Id $identity.pid -ErrorAction SilentlyContinue
$expected = Join-Path $PSScriptRoot 'q4-8060s-1224\gufo.exe'
if ($worker -and $worker.Path -ieq $expected -and $worker.StartTime.ToUniversalTime().Ticks.ToString() -eq $identity.startedTicks) {
    if ($OnlyIfIdle) {
        $slots = @(Invoke-RestMethod "http://127.0.0.1:$($identity.port)/slots" -TimeoutSec 4 | ForEach-Object { $_ })
        if (-not $slots.Count -or @($slots | Where-Object { $_.is_processing -ne $false }).Count) {
            throw 'Gufo is processing a response. Retry after it finishes.'
        }
    }
    $worker.Kill()
    if (-not $worker.WaitForExit(15000)) { throw 'Gufo shutdown timed out.' }
}
[IO.File]::Delete($marker)
& (Join-Path $PSScriptRoot 'Stop-GufoChat.ps1')
