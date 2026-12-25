# Called in a dedicated Qwen terminal process. GitHub credentials stay with gh.
$githubRoot = Join-Path $env:LOCALAPPDATA 'AtomicChat-Qwen4\agent\github'
$ghPath = Join-Path $githubRoot 'bin\gh.exe'
$ghConfig = Join-Path $githubRoot 'account'
if ((Test-Path -LiteralPath $ghPath -PathType Leaf) -and
    (Get-FileHash -LiteralPath $ghPath -Algorithm SHA256).Hash -ceq '0F91A3524706CD8DD4842BA269D972952683E5380DBF73C86330195E7A6E8CAB') {
    $env:GH_HOST = 'github.com'
    $env:GH_CONFIG_DIR = $ghConfig
    $env:GH_NO_UPDATE_NOTIFIER = '1'
    $env:Path = (Split-Path -Parent $ghPath) + ';' + $env:Path
    if (!$env:GH_TOKEN -and !$env:GITHUB_TOKEN -and !$env:GIT_CONFIG_GLOBAL) {
        $env:GIT_CONFIG_GLOBAL = Join-Path $githubRoot 'qwen.gitconfig'
    }
} else {
    Write-Warning 'Qwen4 GitHub CLI verification failed. Check the local installation.'
}
