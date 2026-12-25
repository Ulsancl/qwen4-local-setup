[CmdletBinding(DefaultParameterSetName='Request')]
param(
    [Parameter(Mandatory, ParameterSetName='Request')][string]$RequestBase64,
    [Parameter(Mandatory, ParameterSetName='File')][string]$RequestPath,
    [Parameter(Mandatory, ParameterSetName='Worker')][switch]$Worker
)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
[Console]::OutputEncoding = $utf8

function Send-Result($Result) {
    [Console]::WriteLine((ConvertTo-Json -InputObject $Result -Depth 7 -Compress))
}

function Short-Text([string]$Value, [int]$Maximum = 120) {
    if ($Value.Length -gt $Maximum) { return $Value.Substring(0, $Maximum) }
    return $Value
}

function Get-WindowRecord($Element) {
    $current = $Element.Current
    $handle = $current.NativeWindowHandle
    if ($handle -eq 0 -or $current.IsOffscreen -or -not $current.Name) { return }
    if ($current.ClassName -in @('Shell_TrayWnd','Shell_SecondaryTrayWnd','Progman','WorkerW')) { return }
    $process = Get-Process -Id $current.ProcessId -ErrorAction SilentlyContinue
    if (-not $process -or -not $process.StartTime) { return }
    $windowId = '{0}:{1}:{2}' -f $process.Id, $process.StartTime.ToUniversalTime().Ticks, $handle
    [pscustomobject]@{
        windowId = $windowId
        app = $process.ProcessName
        title = Short-Text $current.Name
    }
}

function Get-WindowElements {
    $root = [Windows.Automation.AutomationElement]::RootElement
    return ,$root.FindAll([Windows.Automation.TreeScope]::Children, [Windows.Automation.Condition]::TrueCondition)
}

function Find-Window([string]$WindowId) {
    if ($WindowId -notmatch '^\d+:\d+:-?\d+$') { throw 'Supply a windowId returned by list_windows.' }
    foreach ($window in (Get-WindowElements)) {
        try { $record = Get-WindowRecord $window } catch { continue }
        if ($record -and $record.windowId -ceq $WindowId) { return $window }
    }
    throw 'The selected window is no longer available. List windows again.'
}

function Get-ControlRecord($Element) {
    $current = $Element.Current
    if ($current.IsOffscreen -or $current.IsPassword) { return }
    $type = $current.ControlType.ProgrammaticName -replace '^ControlType\.',''
    $name = Short-Text $current.Name
    $identity = @(
        ($Element.GetRuntimeId() -join '.')
        $current.ProcessId
        $current.NativeWindowHandle
        $type
        $current.AutomationId
        $current.ClassName
        $name
    ) -join [char]31
    $digest = $sha.ComputeHash($utf8.GetBytes($identity))
    $controlId = [BitConverter]::ToString($digest, 0, 16).Replace('-','').ToLowerInvariant()
    $actions = [Collections.Generic.List[string]]::new()
    if ($current.IsEnabled -and $Element.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::IsInvokePatternAvailableProperty)) {
        $actions.Add('invoke')
    }
    if ($Element.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty)) {
        $pattern = $Element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        if ($current.IsEnabled -and -not $pattern.Current.IsReadOnly) { $actions.Add('set_text') }
        $actions.Add('read_text')
    } elseif ($Element.GetCurrentPropertyValue([Windows.Automation.AutomationElement]::IsTextPatternAvailableProperty)) {
        $actions.Add('read_text')
    }
    [pscustomobject]@{controlId=$controlId; type=$type; name=$name; automationId=(Short-Text $current.AutomationId); actions=$actions.ToArray()}
}

function Get-WindowControls($Window, [string]$Wanted, [int]$Offset = 0) {
    $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    $queue = [Collections.Generic.Queue[object]]::new()
    $queue.Enqueue($Window)
    $controls = [Collections.Generic.List[object]]::new()
    $seen = 0
    $queued = 1
    $cut = $false
    while ($queue.Count -gt 0) {
        $element = $queue.Dequeue()
        try {
            $record = Get-ControlRecord $element
            if ($record -and ($record.name -or $record.actions.Length -gt 0)) {
                if ($Wanted) {
                    if ($record.controlId -ceq $Wanted) { return @{element=$element; record=$record} }
                } elseif ($seen -ge $Offset) {
                    if ($controls.Count -eq 60) { return @{controls=$controls.ToArray(); nextOffset=$seen; truncated=$true} }
                    $controls.Add($record)
                }
                $seen++
            }
            $child = $walker.GetFirstChild($element)
            while ($null -ne $child) {
                if ($queued -ge 512) { $cut = $true; break }
                $queue.Enqueue($child)
                $queued++
                $child = $walker.GetNextSibling($child)
            }
        } catch [Windows.Automation.ElementNotAvailableException] { continue }
    }
    if ($Wanted) { throw 'Control changed or disappeared. List controls again.' }
    return @{controls=$controls.ToArray(); nextOffset=$null; truncated=$cut}
}

function Invoke-DesktopRequest($Request) {
    $action = [string]$Request.action
    switch -CaseSensitive ($action) {
        'list_windows' {
            $windows = @(foreach ($candidate in (Get-WindowElements)) {
                try { Get-WindowRecord $candidate } catch [Windows.Automation.ElementNotAvailableException] { continue }
            })
            return @{ok=$true;windows=$windows}
        }
        'launch' {
            $binary = switch -CaseSensitive ([string]$Request.app) {
                'notepad' { 'System32\notepad.exe' }
                'calculator' { 'System32\calc.exe' }
                'explorer' { 'explorer.exe' }
                default { throw 'Supported apps: notepad, calculator, explorer.' }
            }
            $null = Start-Process -FilePath (Join-Path $env:SystemRoot $binary) -WindowStyle Normal -PassThru
            return @{ok=$true;app=$Request.app;status='launched'}
        }
        default {
            if ($action -notin @('list_controls','focus','invoke','read_text','set_text')) { throw 'Unknown desktop action.' }
        }
    }
    $window = Find-Window $Request.windowId
    if ($action -eq 'focus') {
        $window.SetFocus()
        return @{ok=$true;windowId=$Request.windowId;status='focused'}
    }
    if ($action -eq 'list_controls') {
        $offset = [int]$Request.offset
        if ($offset -lt 0 -or $offset -gt 511) { throw 'offset must be between 0 and 511.' }
        $records = Get-WindowControls $window '' $offset
        $records.ok = $true
        $records.windowId = $Request.windowId
        return $records
    }
    if ([string]$Request.controlId -cnotmatch '^[a-f0-9]{32}$') { throw 'Supply a controlId returned by list_controls.' }
    $hit = Get-WindowControls $window $Request.controlId
    $element = $hit.element
    if ($hit.record.actions -cnotcontains $action -or $element.Current.IsPassword) { throw 'This control does not support the requested action.' }
    if ($action -eq 'read_text') {
        $pattern = $null
        $value = if ($element.TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern,[ref]$pattern)) {
            Short-Text $pattern.Current.Value 4097
        } else {
            $element.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(4097)
        }
        return @{ok=$true;text=(Short-Text $value 4096);truncated=($value.Length -gt 4096)}
    }
    if ($action -eq 'set_text') {
        if ($Request.text -isnot [string] -or $Request.text.Length -gt 8192) { throw 'text must be a string of at most 8192 characters.' }
        $element.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($Request.text)
    } else {
        $element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    return @{ok=$true;windowId=$Request.windowId;controlId=$Request.controlId;action=$action}
}

try {
    if ($Worker) {
        $encoded = [Console]::In.ReadLine()
        if (-not $encoded -or $encoded.Length -gt 131072) { throw 'Invalid request size.' }
        $request = $utf8.GetString([Convert]::FromBase64String($encoded)) | ConvertFrom-Json
        Add-Type -AssemblyName UIAutomationClient
        Add-Type -AssemblyName UIAutomationTypes
        $sha = [Security.Cryptography.SHA256]::Create()
        try { Send-Result (Invoke-DesktopRequest $request) } finally { $sha.Dispose() }
        exit 0
    }
    if ($RequestPath) {
        $info = Get-Item -LiteralPath $RequestPath -ErrorAction Stop
        if ($info.PSIsContainer -or $info.Length -gt 98304) { throw 'Invalid request size.' }
        $RequestBase64 = [Convert]::ToBase64String($utf8.GetBytes([IO.File]::ReadAllText($info.FullName, $utf8)))
    }
    if ($RequestBase64.Length -gt 131072 -or $RequestBase64 -notmatch '^[a-zA-Z0-9+/]*={0,2}$') { throw 'Invalid request encoding or size.' }
    # UI Automation providers live in the controlled apps and can hang. The
    # child gives every call a hard deadline without terminating a target app.
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $start.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Worker'
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = $utf8
    $start.StandardErrorEncoding = $utf8
    $proc = [Diagnostics.Process]::Start($start)
    try {
        $output = $proc.StandardOutput.ReadToEndAsync()
        $errors = $proc.StandardError.ReadToEndAsync()
        $proc.StandardInput.WriteLine($RequestBase64)
        $proc.StandardInput.Close()
        if (-not $proc.WaitForExit(15000)) {
            $proc.Kill()
            throw 'Desktop action timed out. Inspect the window before retrying.'
        }
        $body = $output.GetAwaiter().GetResult().Trim()
        if (-not $body) { throw ('Desktop worker failed. ' + (Short-Text $errors.GetAwaiter().GetResult() 240)) }
        [Console]::WriteLine($body)
        exit $proc.ExitCode
    } finally { $proc.Dispose() }
} catch {
    Send-Result @{ok=$false;error=(Short-Text $_.Exception.GetBaseException().Message 280)}
    exit 1
}
