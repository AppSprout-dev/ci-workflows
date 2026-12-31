# Prove runner-env works under Windows PowerShell 5.1 with pwsh absent from PATH.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($PSVersionTable.PSVersion.Major -ne 5) {
    throw ("expected Windows PowerShell 5.1, got {0}" -f $PSVersionTable.PSVersion)
}

$pwshCmd = Get-Command -Name pwsh -ErrorAction SilentlyContinue
if ($null -ne $pwshCmd) {
    throw ("pwsh is still on PATH at {0}; this leg must prove the 5.1 fallback" -f $pwshCmd.Source)
}

$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ("runner-env-ps51-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null

try {
    $env:RUNNER_NAME = 'windows-ps51-runner'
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

    $setup = Join-Path $root 'actions/runner-env/setup.ps1'
    & $setup
    if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {
        throw "setup.ps1 failed under Windows PowerShell with exit $LASTEXITCODE"
    }

    $out = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($out -notmatch 'isolated=true') { throw "5.1 run was not isolated: $out" }
    if ($out -notmatch 'dotnet_ready=true') { throw "dotnet was not ready under 5.1: $out" }
    if ($out -notmatch 'installs_skipped=true') { throw "existing dotnet should skip installs: $out" }

    $bytes = [System.IO.File]::ReadAllBytes($env:GITHUB_OUTPUT)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        throw 'GITHUB_OUTPUT was written with a UTF-8 BOM; Windows PowerShell 5.1 utf8 encoding is not safe here'
    }

    $env:INPUT_DOTNET = 'ture'
    $rejected = $false
    try {
        & $setup
        if ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) { $rejected = $true }
    } catch {
        $rejected = $true
    }
    if (-not $rejected) { throw 'Windows PowerShell 5.1 runner-env accepted dotnet=ture' }
    Write-Output 'runner-env Windows PowerShell 5.1 rejected dotnet=ture'

    Write-Output ("runner-env Windows PowerShell {0} self-test passed with pwsh absent" -f $PSVersionTable.PSVersion)
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
