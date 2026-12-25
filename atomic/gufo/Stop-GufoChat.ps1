[CmdletBinding()]
param()
& (Join-Path $PSScriptRoot 'Start-GufoChat.ps1') -Stop
