# Windows PowerShell 5.1+. Simulate a running server with an ephemeral loopback
# listener and test the actual launcher. No real process or HTTP calls.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path (Split-Path $PSScriptRoot -Parent) 'atomic\gufo\Start-GufoServer.ps1'
$work = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
try {
    $null = [IO.Directory]::CreateDirectory($work)
    $listener.Start()
    $listenPort = $listener.LocalEndpoint.Port
    $exe = Join-Path $work 'mock.exe'
    $modelA = Join-Path $work 'A.gguf'
    $modelB = Join-Path $work 'B.gguf'
    $record = Join-Path $work 'process.json'
    foreach ($path in @($exe, $modelA, $modelB)) { [IO.File]::WriteAllText($path, 'fixture') }
    $mockProcess = [pscustomobject]@{Id=123; Path=$exe; StartTime=[datetime]::UtcNow}
    function Get-Process { param($Id, $ErrorAction) if ($Id -eq 123) { $mockProcess } }
    function Start-Process { throw 'Unexpected launch' }
    function Stop-Process { throw 'Unexpected stop' }
    function Invoke-RestMethod {
        param($Uri, $TimeoutSec)
        if ($Uri -ne "http://127.0.0.1:$listenPort/v1/models") { throw 'Unexpected API call' }
        [pscustomobject]@{data=@([pscustomobject]@{id='atomic-qwen4'})}
    }
    $entry = @{
        pid=123; startedTicks=$mockProcess.StartTime.Ticks.ToString(); port=$listenPort; model=$modelA
        context=1048576; windowProfile='q4-full-v1'
    }
    $options = @{Executable=$exe; Port=$listenPort; StateDir=$work; PassThru=$true}
    [IO.File]::WriteAllText($record, ($entry | ConvertTo-Json))
    $result = & $launcher @options -Model $modelA
    if ($result.Id -ne 123 -or $result.Created -ne $false) { throw 'Matching server not reused.' }
    foreach ($case in @('model', 'port', 'missing')) {
        $entry.model = $modelA
        $entry.port = $listenPort
        if ($case -eq 'model') { $entry.model = $modelB }
        if ($case -eq 'port') { $entry.port = $listenPort - 1 }
        if ($case -eq 'missing') { $entry.Remove('model') }
        $old = $entry | ConvertTo-Json
        [IO.File]::WriteAllText($record, $old)
        try {
            & $launcher @options -Model $modelA
            throw "Incorrectly reused server: $case"
        } catch {
            if ($_.Exception.Message -notlike 'Different running model or port.*') { throw }
        }
        if ([IO.File]::ReadAllText($record) -cne $old) { throw 'Unexpected record change.' }
    }
    Write-Host 'Server identity tests passed.'
} finally {
    $listener.Stop()
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
