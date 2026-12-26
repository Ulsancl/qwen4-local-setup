# Run only the launcher's selection block with in-memory workers. No process,
# network, browser or weight file is used by this test.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path (Split-Path $PSScriptRoot) 'atomic/Start-Qwen.ps1'
$parseErrors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($launcher, [ref]$null, [ref]$parseErrors)
if ($parseErrors) { throw $parseErrors[0] }
$locks = @($ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.CommandAst] -and
        $node.GetCommandName() -eq 'Invoke-QwenLocked'
}, $true))
if ($locks.Count -ne 1) { throw 'Expected one locked engine-selection block' }
$choose = $locks[0].CommandElements[1].ScriptBlock.GetScriptBlock()

function Get-QwenSelection { return 'Q8' }
function Get-QwenProcess { if ($Ready) { return [pscustomobject]@{ Id = 7 } } }
function Wait-QwenReady { return $Ready }
function Assert-QwenFiles($choice) {
    $events.Add("check-$choice")
    if ($Missing) { throw 'missing weights' }
}
function Stop-FlashForQwen { $events.Add('stop'); return $false }
function Open-DefaultGufo { $events.Add('gufo'); return [pscustomobject]@{ Engine = 'Gufo' } }
function Open-QwenModel($choice) { $events.Add("start-$choice"); return [pscustomobject]@{ Id = 8 } }

function Test-Selection($Quant, $Vulkan, $Ready, $Missing, $Expected) {
    $events = [Collections.Generic.List[string]]::new()
    try {
        $null = & $choose
    } catch {
        if ($_.Exception.Message -ne 'missing weights') { throw }
        $events.Add('unavailable')
    }
    if (($events -join ',') -ne $Expected) {
        throw "Expected $Expected but got $($events -join ',')"
    }
}

Test-Selection 'Q8' $false ''   $true  'stop,gufo'
Test-Selection 'Q8' $true  ''   $true  'check-Q8,unavailable'
Test-Selection 'Q4' $false ''   $true  'check-Q4,unavailable'
Test-Selection 'Q8' $true  'Q4' $true  'check-Q8,unavailable'
Test-Selection 'Q4' $true  'Q8' $true  'check-Q4,unavailable'
Test-Selection 'Q4' $true  'Q4' $true  'stop,start-Q4'
Test-Selection 'Q8' $true  'Q8' $true  'stop,start-Q8'
Test-Selection 'Q8' $true  ''   $false 'check-Q8,stop,start-Q8'
Test-Selection 'Q4' $false 'Q8' $false 'check-Q4,stop,start-Q4'
'PASS 9 engine-selection cases'
