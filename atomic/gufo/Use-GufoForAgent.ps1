param([switch]$ProfileOnly)
$ErrorActionPreference = 'Stop'
$installRoot = Split-Path $PSScriptRoot -Parent
. (Join-Path $installRoot 'Qwen-Common.ps1')
$sourceConfig = [IO.File]::ReadAllText((Join-Path $installRoot 'agent\opencode.json'))
$baseUri = 'http://127.0.0.1:18082/v1'
if (($sourceConfig | ConvertFrom-Json).providers.local.settings.baseURL -ne $baseUri) {
    throw 'The local provider URL changed. Check the Gufo profile before switching.'
}
$agentConfig = Join-Path $PSScriptRoot 'opencode.gufo.json'
$gufoConfig = $sourceConfig.Replace($baseUri, 'http://127.0.0.1:18086/v1')
if (-not $ProfileOnly) {
    & (Join-Path $installRoot 'Start-Qwen.ps1') -Quant Q8 -NoBrowser | Out-Null
}
Invoke-QwenLocked {
    if ((-not [IO.File]::Exists($agentConfig)) -or [IO.File]::ReadAllText($agentConfig) -cne $gufoConfig) {
        $pending = "$agentConfig.new"
        try {
            [IO.File]::WriteAllText($pending, $gufoConfig, [Text.UTF8Encoding]::new($false))
            if ([IO.File]::Exists($agentConfig)) {
                [IO.File]::Replace($pending, $agentConfig, [Management.Automation.Language.NullString]::Value)
            } else { [IO.File]::Move($pending, $agentConfig) }
        } finally {
            if ([IO.File]::Exists($pending)) { [IO.File]::Delete($pending) }
        }
    }
}
$env:OPENCODE_CONFIG = $agentConfig
