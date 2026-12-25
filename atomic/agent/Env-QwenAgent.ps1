# Dot-source before starting the isolated local Qwen agent.
param([switch]$VulkanProfile)
$agentProfileRoot = Join-Path $PSScriptRoot 'profile'
$env:XDG_CONFIG_HOME = Join-Path $agentProfileRoot 'config'
$env:XDG_DATA_HOME = Join-Path $agentProfileRoot 'data'
$env:XDG_STATE_HOME = Join-Path $agentProfileRoot 'state'
$env:XDG_CACHE_HOME = Join-Path $agentProfileRoot 'cache'
$env:TEMP = Join-Path $agentProfileRoot 'temp'
$env:TMP = $env:TEMP
$env:OPENCODE_CONFIG = Join-Path $PSScriptRoot 'opencode.json'
if (-not $VulkanProfile) {
    & (Join-Path (Split-Path $PSScriptRoot -Parent) 'gufo\Use-GufoForAgent.ps1') -ProfileOnly
}
$env:OPENCODE_CONFIG_DIR = Join-Path $env:XDG_CONFIG_HOME 'opencode'
$env:OPENCODE_DISABLE_PROJECT_CONFIG = '1'
$env:OPENCODE_CONFIG_PROJECT_DISABLE = '1'
$env:OPENCODE_DISABLE_MODELS_FETCH = '1'
$env:OPENCODE_DISABLE_FREE_MODELS = '1'
$env:OPENCODE_DISABLE_AUTOUPDATE = '1'
$env:OPENCODE_DISABLE_CLAUDE_CODE = '1'
$env:OTEL_SDK_DISABLED = 'true'
$env:DO_NOT_TRACK = '1'
$env:ATOMIC_LOCAL_API_KEY = 'local'
foreach ($folder in @($env:OPENCODE_CONFIG_DIR, $env:XDG_DATA_HOME, $env:XDG_STATE_HOME, $env:XDG_CACHE_HOME, $env:TEMP)) {
    $null = [IO.Directory]::CreateDirectory($folder)
}
# Shortcuts launch from Explorer, whose PATH may not include the local coding utilities.
$toolFolders = @(Join-Path $PSScriptRoot 'bin')
if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) {
    $runtimePackage = Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1
    if ($runtimePackage.InstallLocation) {
        $gitDir = Join-Path $runtimePackage.InstallLocation 'dependencies\native\git\cmd'
        if ([IO.File]::Exists((Join-Path $gitDir 'git.exe'))) { $toolFolders += $gitDir }
    }
}
if (-not (Get-Command rg.exe -ErrorAction SilentlyContinue)) {
    $codexPackage = Get-AppxPackage 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1
    if ($codexPackage.InstallLocation) {
        $rgDir = Join-Path $codexPackage.InstallLocation 'app\resources'
        if ([IO.File]::Exists((Join-Path $rgDir 'rg.exe'))) { $toolFolders += $rgDir }
    }
}
# Make the installed Android SDK available to the agent's shell commands.
$androidSdkCandidates = @(
    $env:ANDROID_HOME
    $env:ANDROID_SDK_ROOT
    (Join-Path $env:LOCALAPPDATA 'Android\Sdk')
)
foreach ($androidSdk in $androidSdkCandidates) {
    if ([string]::IsNullOrWhiteSpace($androidSdk)) { continue }
    $platformTools = Join-Path $androidSdk 'platform-tools'
    if (-not [IO.File]::Exists((Join-Path $platformTools 'adb.exe'))) { continue }
    $env:ANDROID_HOME = $androidSdk
    if ($env:ANDROID_SDK_ROOT) { $env:ANDROID_SDK_ROOT = $androidSdk }
    $toolFolders += $platformTools
    $emulatorTools = Join-Path $androidSdk 'emulator'
    if ([IO.File]::Exists((Join-Path $emulatorTools 'emulator.exe'))) {
        $toolFolders += $emulatorTools
    }
    break
}

$env:Path = (@($toolFolders) + @($env:Path)) -join ';'
