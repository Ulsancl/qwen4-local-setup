[CmdletBinding()]
param([Parameter(Mandatory=$true)][string]$Output, [switch]$Render)
$ErrorActionPreference = 'Stop'
$base = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$src = Join-Path $PSScriptRoot 'center\MarketDesk\control'
$target = [IO.Path]::GetFullPath($Output)
if ([IO.Path]::GetExtension($target) -ine '.exe' -or (Test-Path -LiteralPath $target)) {
    throw '기존 파일을 덮어쓰지 않습니다. 새 EXE 경로를 지정하세요.'
}
$options = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',"/out:$target",
    "/resource:$src\Hub.xaml,Hub.xaml",'/reference:System.Windows.Forms.dll','/reference:System.Web.Extensions.dll',
    '/reference:System.Xaml.dll','/reference:System.Drawing.dll')
foreach ($lib in 'WindowsBase','PresentationCore','PresentationFramework') {
    $options += "/reference:$base\WPF\$lib.dll"
}
if ($Render) { $options += '/define:RENDER' }
& (Join-Path $base 'csc.exe') @options (Join-Path $src 'Hub.cs')
if ($LASTEXITCODE -ne 0) { throw 'Qwen4 제어센터 빌드 실패' }
Get-FileHash -Algorithm SHA256 -LiteralPath $target
