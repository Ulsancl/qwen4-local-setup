param([switch]$NoDialog)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Qwen-Common.ps1')

try {
    Invoke-QwenLocked {
        $stopGufo = Join-Path $qwenRoot 'gufo\Stop-GufoIfOwned.ps1'
        if ([IO.File]::Exists($stopGufo)) { & $stopGufo }
        $server = Get-QwenProcess
        if ($server) {
            $server.Kill()
            if (-not $server.WaitForExit(15000)) { throw '모델 서버 종료 시간이 초과됐습니다.' }
        }
        if ([IO.File]::Exists($qwenMarker)) { [IO.File]::Delete($qwenMarker) }
        Write-Output 'Stopped'
    }
} catch {
    if (-not $NoDialog) { Show-QwenError $_.Exception.Message }
    throw
}
