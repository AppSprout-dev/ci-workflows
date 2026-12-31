# Prove runner-env .NET reuse rules on Windows.
# Compatible with Windows PowerShell 5.1 and PowerShell 7.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ("runner-env-dotnet-guards-" + [guid]::NewGuid().ToString('N'))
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

function Reset-ActionFiles {
    Set-Content -LiteralPath $env:GITHUB_ENV -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_PATH -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_OUTPUT -Value '' -Encoding ascii
}

try {
    $dotnetCmd = Get-Command -Name dotnet -ErrorAction SilentlyContinue
    if ($null -eq $dotnetCmd) {
        throw 'this leg requires an existing dotnet on PATH'
    }
    $realDotnet = [string]$dotnetCmd.Source
    $realVersion = [string](& dotnet --version)
    Write-Output ("existing dotnet source={0} version={1}" -f $realDotnet, $realVersion)

    $env:RUNNER_ENVIRONMENT = 'self-hosted'
    $env:INPUT_RUST = 'false'
    $env:INPUT_PYTHON_UV = 'false'
    $env:INPUT_NODE = 'false'
    $env:INPUT_FORCE_ISOLATION = 'true'
    $env:INPUT_PYTHON_VERSION = '3.12'
    $env:INPUT_RUST_COMPONENTS = ''
    $env:INPUT_DOTNET_CHANNEL = '8.0'

    # --- keep the existing SDK, including a second call in the same job ---
    $env:RUNNER_NAME = 'windows-keep-dotnet-guard'
    $env:CI_CACHE_ROOT = Join-Path $work 'keep-cache'
    $env:GITHUB_ENV = Join-Path $work 'keep.env'
    $env:GITHUB_PATH = Join-Path $work 'keep.path'
    $env:GITHUB_OUTPUT = Join-Path $work 'keep.output'
    $env:INPUT_CACHE_ROOT = $env:CI_CACHE_ROOT
    $env:INPUT_DOTNET = 'true'

    Reset-ActionFiles
    Invoke-Setup
    $keepOut = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($keepOut -notmatch 'installs_skipped=true') { throw "existing dotnet was not reused: $keepOut" }
    if ($keepOut -notmatch 'dotnet_ready=true') { throw "dotnet was not ready: $keepOut" }
    $isolated = Join-Path $env:CI_CACHE_ROOT 'windows-keep-dotnet-guard/dotnet/dotnet.exe'
    if (Test-Path -LiteralPath $isolated) {
        throw "runner-env installed an isolated SDK at $isolated over an existing PATH dotnet"
    }
    $afterCmd = Get-Command -Name dotnet -ErrorAction Stop
    if ([string]$afterCmd.Source -ne $realDotnet) {
        throw ("dotnet source changed: {0} -> {1}" -f $realDotnet, $afterCmd.Source)
    }
    if ([string](& dotnet --version) -ne $realVersion) {
        throw 'existing dotnet version changed'
    }

    Reset-ActionFiles
    Invoke-Setup
    $secondKeep = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($secondKeep -notmatch 'installs_skipped=true') { throw "second keep-dotnet call installed a toolchain: $secondKeep" }
    if ([string](& dotnet --version) -ne $realVersion) { throw 'second call changed the existing SDK' }

    # --- second call sees this runner's own isolated dotnet ---
    $isoCache = Join-Path $work 'iso-cache'
    $isoParent = Join-Path $isoCache 'windows-iso-dotnet'
    New-Item -ItemType Directory -Path $isoParent | Out-Null
    $isoDir = Join-Path $isoParent 'dotnet'
    $realDotnetDir = Split-Path -Parent $realDotnet
    # A lone copied dotnet.exe cannot run. Point the isolated home at the real SDK.
    New-Item -ItemType Junction -Path $isoDir -Target $realDotnetDir | Out-Null
    $isoDotnet = Join-Path $isoDir 'dotnet.exe'
    if (-not (Test-Path -LiteralPath $isoDotnet)) {
        throw "isolated junction did not expose $isoDotnet"
    }
    $env:PATH = $isoDir + [IO.Path]::PathSeparator + $env:PATH
    $env:RUNNER_NAME = 'windows-iso-dotnet'
    $env:CI_CACHE_ROOT = $isoCache
    $env:GITHUB_ENV = Join-Path $work 'iso.env'
    $env:GITHUB_PATH = Join-Path $work 'iso.path'
    $env:GITHUB_OUTPUT = Join-Path $work 'iso.output'
    $env:INPUT_CACHE_ROOT = $env:CI_CACHE_ROOT
    $env:INPUT_DOTNET = 'true'

    Reset-ActionFiles
    Invoke-Setup
    $isoOut = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($isoOut -notmatch 'dotnet_ready=true') { throw "isolated second call was not ready: $isoOut" }
    $isoCmd = Get-Command -Name dotnet -ErrorAction Stop
    if ([IO.Path]::GetFullPath([string]$isoCmd.Source) -ne [IO.Path]::GetFullPath($isoDotnet)) {
        throw ("isolated dotnet was replaced on the second call: {0}" -f $isoCmd.Source)
    }

    Reset-ActionFiles
    Invoke-Setup
    $isoSecond = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($isoSecond -notmatch 'dotnet_ready=true') { throw "repeated isolated call was not ready: $isoSecond" }

    # --- non-.NET job with dotnet on PATH and a leftover isolated SDK ---
    $leftCache = Join-Path $work 'left-cache'
    $leftDir = Join-Path $leftCache 'windows-non-dotnet/dotnet'
    New-Item -ItemType Directory -Path $leftDir | Out-Null
    Set-Content -LiteralPath (Join-Path $leftDir 'dotnet.exe') -Value 'leftover' -Encoding ascii
    $env:RUNNER_NAME = 'windows-non-dotnet'
    $env:CI_CACHE_ROOT = $leftCache
    $env:GITHUB_ENV = Join-Path $work 'left.env'
    $env:GITHUB_PATH = Join-Path $work 'left.path'
    $env:GITHUB_OUTPUT = Join-Path $work 'left.output'
    $env:INPUT_CACHE_ROOT = $env:CI_CACHE_ROOT
    $env:INPUT_DOTNET = 'false'

    Reset-ActionFiles
    Invoke-Setup
    $leftOut = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($leftOut -notmatch 'isolated=true') { throw "non-.NET job was not isolated: $leftOut" }
    if ([string](& dotnet --version) -ne $realVersion) { throw 'non-.NET job changed the existing SDK' }

    Write-Output 'runner-env Windows dotnet guard self-test passed'
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
