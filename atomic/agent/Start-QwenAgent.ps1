[CmdletBinding(DefaultParameterSetName='Open')]
param(
    [Parameter(Position=0,ParameterSetName='Open')][string]$Project,
    [Parameter(Mandatory=$true,ParameterSetName='Pick')][switch]$PickFolder,
    [switch]$UseGufo
)
$ErrorActionPreference = 'Stop'
$install = Split-Path -Parent $PSScriptRoot
try {
    $defaultProject = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Qwen4 작업'
    if ($PickFolder -or -not $Project) {
        [IO.Directory]::CreateDirectory($defaultProject) | Out-Null
    }
    if ($PickFolder) {
        Add-Type -AssemblyName System.Windows.Forms
        $picker = New-Object Windows.Forms.FolderBrowserDialog
        try {
            $picker.Description = 'Qwen4 에이전트가 작업할 프로젝트 폴더를 선택하세요.'
            $picker.SelectedPath = $defaultProject
            if ($picker.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return }
            $Project = $picker.SelectedPath
        } finally { $picker.Dispose() }
    }
    if (-not $Project) { $Project = $defaultProject }
    $directory = Get-Item -LiteralPath $Project -ErrorAction Stop
    if (-not $directory.PSIsContainer -or $directory.PSProvider.Name -ne 'FileSystem') { throw '파일 시스템의 작업 폴더를 선택하세요.' }
    Write-Host '로컬 Qwen4에 연결하는 중입니다.'
    $launch = @{ NoBrowser = $true; PassThru = $true }
    if ($UseGufo) { $launch.Quant = 'Q8' }
    $backend = & (Join-Path $install 'Start-Qwen.ps1') @launch
    . (Join-Path $PSScriptRoot 'Env-QwenAgent.ps1') -VulkanProfile:($backend.Engine -eq 'Vulkan')
    Set-Location -LiteralPath $directory.FullName
    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
    $host.UI.RawUI.WindowTitle = 'Qwen4 작업 에이전트'
    & (Join-Path $PSScriptRoot 'bin\opencode.exe') --standalone $directory.FullName
    if ($LASTEXITCODE -ne 0) { throw "OpenCode가 종료 코드 $LASTEXITCODE 를 반환했습니다." }
} catch {
    $message = $_.Exception.Message
    Write-Warning $message
    $null = (New-Object -ComObject WScript.Shell).Popup($message, 0, 'Qwen4 작업 에이전트', 16)
    exit 1
}
