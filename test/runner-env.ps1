# Prove the Windows runner-env path is warm and idempotent on the second run.
# Compatible with Windows PowerShell 5.1 and PowerShell 7.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ("runner-env-test-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null

function Invoke-Setup {
    $setup = Join-Path $root 'actions/runner-env/setup.ps1'
    $pwshCmd = Get-Command -Name pwsh -ErrorAction SilentlyContinue
    if ($null -ne $pwshCmd) {
        & $pwshCmd.Source -NoProfile -File $setup
    } else {
        & $setup
    }
    if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "setup.ps1 failed with exit $LASTEXITCODE"
    }
}

try {
    $env:RUNNER_NAME = 'windows-test-runner'
    $env:RUNNER_ENVIRONMENT = 'self-hosted'
    $env:CI_CACHE_ROOT = Join-Path $work 'cache'
    $env:GITHUB_ENV = Join-Path $work 'github.env'
    $env:GITHUB_PATH = Join-Path $work 'github.path'
    $env:GITHUB_OUTPUT = Join-Path $work 'github.output'
    $env:INPUT_RUST = 'false'
    $env:INPUT_PYTHON_UV = 'false'
    $env:INPUT_NODE = 'false'
    $env:INPUT_DOTNET = 'true'
    $env:INPUT_FORCE_ISOLATION = 'true'
    $env:INPUT_CACHE_ROOT = $env:CI_CACHE_ROOT
    $env:INPUT_PYTHON_VERSION = '3.12'
    $env:INPUT_RUST_COMPONENTS = ''
    $env:INPUT_DOTNET_CHANNEL = '8.0'

    Set-Content -LiteralPath $env:GITHUB_ENV -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_PATH -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_OUTPUT -Value '' -Encoding ascii
    Invoke-Setup
    $first = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($first -notmatch 'isolated=true') { throw "first run was not isolated: $first" }
    if ($first -notmatch 'warm=false') { throw "first run should be cold: $first" }
    if ($first -notmatch 'dotnet_ready=true') { throw "dotnet was not ready: $first" }
    $stamp = Join-Path $env:CI_CACHE_ROOT 'windows-test-runner/.runner-env-stamp'
    if (-not (Test-Path -LiteralPath $stamp)) { throw 'stamp file missing after first run' }
    $firstStamp = Get-Content -LiteralPath $stamp -Raw

    Set-Content -LiteralPath $env:GITHUB_ENV -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_PATH -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_OUTPUT -Value '' -Encoding ascii
    Invoke-Setup
    $second = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($second -notmatch 'warm=true') { throw "second run was not warm: $second" }
    if ($second -notmatch 'installs_skipped=true') { throw "second run did not skip installs: $second" }
    $secondStamp = Get-Content -LiteralPath $stamp -Raw
    if ($firstStamp -ne $secondStamp) { throw 'stamp changed on warm rerun' }

    $env:RUNNER_ENVIRONMENT = 'github-hosted'
    $env:INPUT_FORCE_ISOLATION = 'false'
    Set-Content -LiteralPath $env:GITHUB_OUTPUT -Value '' -Encoding ascii
    Invoke-Setup
    $hosted = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($hosted -notmatch 'isolated=false') { throw "GitHub-hosted path was not a no-op: $hosted" }

    $env:RUNNER_ENVIRONMENT = 'self-hosted'
    $env:INPUT_FORCE_ISOLATION = 'true'
    $env:INPUT_DOTNET = 'ture'
    $rejected = $false
    try {
        Invoke-Setup
    } catch {
        $rejected = $true
    }
    if (-not $rejected -and $LASTEXITCODE -eq 0) {
        throw 'runner-env accepted dotnet=ture'
    }
    Write-Output 'runner-env rejected dotnet=ture'

    Write-Output 'runner-env Windows self-test passed'
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
