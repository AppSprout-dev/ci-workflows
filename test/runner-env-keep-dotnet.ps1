# Prove an existing dotnet on PATH is reused and not replaced by SDK 8.0.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$dotnetCmd = Get-Command -Name dotnet -ErrorAction SilentlyContinue
if ($null -eq $dotnetCmd) {
    throw 'this leg requires an existing dotnet on PATH'
}

$beforeSource = [string]$dotnetCmd.Source
$beforeVersion = [string](& dotnet --version)
Write-Output ("existing dotnet source={0} version={1}" -f $beforeSource, $beforeVersion)

$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ("runner-env-keep-dotnet-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null

try {
    $env:RUNNER_NAME = 'windows-keep-dotnet'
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
    # A lower channel must still not replace the SDK already on PATH.
    $env:INPUT_DOTNET_CHANNEL = '8.0'

    Set-Content -LiteralPath $env:GITHUB_ENV -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_PATH -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_OUTPUT -Value '' -Encoding ascii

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

    $out = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($out -notmatch 'isolated=true') { throw "keep-dotnet run was not isolated: $out" }
    if ($out -notmatch 'installs_skipped=true') { throw "existing dotnet was not reused: $out" }
    if ($out -notmatch 'dotnet_ready=true') { throw "dotnet was not ready: $out" }

    $isolated = Join-Path $env:CI_CACHE_ROOT 'windows-keep-dotnet/dotnet/dotnet.exe'
    if (Test-Path -LiteralPath $isolated) {
        throw "runner-env installed an isolated SDK at $isolated over an existing PATH dotnet"
    }

    $afterCmd = Get-Command -Name dotnet -ErrorAction SilentlyContinue
    if ($null -eq $afterCmd) { throw 'dotnet disappeared from PATH' }
    $afterSource = [string]$afterCmd.Source
    $afterVersion = [string](& dotnet --version)
    if ($afterSource -ne $beforeSource) {
        throw ("dotnet source changed: {0} -> {1}" -f $beforeSource, $afterSource)
    }
    if ($afterVersion -ne $beforeVersion) {
        throw ("dotnet version changed: {0} -> {1}" -f $beforeVersion, $afterVersion)
    }

    Write-Output ("existing dotnet kept: source={0} version={1}" -f $afterSource, $afterVersion)
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
