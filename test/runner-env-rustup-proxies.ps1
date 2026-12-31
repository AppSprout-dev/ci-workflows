# Prove runner-env survives stubbed rustup proxies on Windows.
# Compatible with Windows PowerShell 5.1 and PowerShell 7.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ("runner-env-rustup-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null

function Write-Proxy {
    param(
        [string]$Directory,
        [string]$Name,
        [string]$Mode,
        [string]$OrigRustup
    )
    $path = Join-Path $Directory ($Name + '.cmd')
    if ($Mode -eq 'broken') {
        $body = @"
@echo off
echo error: stub $Name is not a usable toolchain 1>&2
exit /b 1
"@
    } else {
        $body = @"
@echo off
if /I not "%RUSTUP_HOME%"=="$OrigRustup" (
  echo error: stub $Name lost its toolchain 1>&2
  exit /b 1
)
echo $Name 1.99.0-stub
"@
    }
    Set-Content -LiteralPath $path -Value $body -Encoding ascii
}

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

function Import-GitHubEnv {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    foreach ($line in Get-Content -LiteralPath $Path) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $idx = $line.IndexOf('=')
        if ($idx -lt 1) { continue }
        $key = $line.Substring(0, $idx)
        $value = $line.Substring($idx + 1)
        [Environment]::SetEnvironmentVariable($key, $value, 'Process')
    }
}

function Import-GitHubPath {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return }
    foreach ($dir in Get-Content -LiteralPath $Path) {
        if ([string]::IsNullOrWhiteSpace($dir)) { continue }
        $env:PATH = $dir + [IO.Path]::PathSeparator + $env:PATH
    }
}

function Reset-ActionFiles {
    Set-Content -LiteralPath $env:GITHUB_ENV -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_PATH -Value '' -Encoding ascii
    Set-Content -LiteralPath $env:GITHUB_OUTPUT -Value '' -Encoding ascii
}

try {
    $origCargo = Join-Path $work 'orig-cargo'
    $origRustup = Join-Path $work 'orig-rustup'
    $stub = Join-Path $work 'usable-bin'
    New-Item -ItemType Directory -Path $origCargo, $origRustup, $stub | Out-Null
    Write-Proxy -Directory $stub -Name 'rustc' -Mode 'usable' -OrigRustup $origRustup
    Write-Proxy -Directory $stub -Name 'cargo' -Mode 'usable' -OrigRustup $origRustup
    Write-Proxy -Directory $stub -Name 'rustup' -Mode 'usable' -OrigRustup $origRustup

    $env:PATH = $stub + [IO.Path]::PathSeparator + $env:PATH
    $env:CARGO_HOME = $origCargo
    $env:RUSTUP_HOME = $origRustup
    $env:RUNNER_NAME = 'windows-rustup-proxy'
    $env:RUNNER_ENVIRONMENT = 'self-hosted'
    $env:CI_CACHE_ROOT = Join-Path $work 'usable-cache'
    $env:GITHUB_ENV = Join-Path $work 'usable.env'
    $env:GITHUB_PATH = Join-Path $work 'usable.path'
    $env:GITHUB_OUTPUT = Join-Path $work 'usable.output'
    $env:INPUT_RUST = 'true'
    $env:INPUT_PYTHON_UV = 'false'
    $env:INPUT_NODE = 'false'
    $env:INPUT_DOTNET = 'false'
    $env:INPUT_FORCE_ISOLATION = 'true'
    $env:INPUT_CACHE_ROOT = $env:CI_CACHE_ROOT
    $env:INPUT_PYTHON_VERSION = '3.12'
    $env:INPUT_RUST_COMPONENTS = ''
    $env:INPUT_DOTNET_CHANNEL = '8.0'

    $before = [string](& rustc --version)
    Write-Output ("usable proxy before: {0}" -f $before)
    Reset-ActionFiles
    Invoke-Setup
    $out = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($out -notmatch 'rust_ready=true') { throw "usable proxy run was not ready: $out" }
    if ($out -notmatch 'installs_skipped=true') { throw "usable proxy was not reused: $out" }
    $isolatedRustc = Join-Path $env:CI_CACHE_ROOT 'windows-rustup-proxy/cargo/bin/rustc.exe'
    if (Test-Path -LiteralPath $isolatedRustc) {
        throw 'runner-env bootstrapped Rust over a usable rustup proxy'
    }

    Import-GitHubEnv $env:GITHUB_ENV
    Import-GitHubPath $env:GITHUB_PATH
    $after = [string](& rustc --version)
    Write-Output ("usable proxy after isolation: {0}" -f $after)
    if ($after -notmatch '1\.99\.0-stub') {
        throw "usable rustup proxy was not reused: $after"
    }

    $broken = Join-Path $work 'broken-bin'
    New-Item -ItemType Directory -Path $broken | Out-Null
    Write-Proxy -Directory $broken -Name 'rustc' -Mode 'broken' -OrigRustup $origRustup
    Write-Proxy -Directory $broken -Name 'cargo' -Mode 'broken' -OrigRustup $origRustup
    Write-Proxy -Directory $broken -Name 'rustup' -Mode 'broken' -OrigRustup $origRustup

    $env:PATH = $broken + [IO.Path]::PathSeparator + $env:PATH
    $env:CARGO_HOME = $origCargo
    $env:RUSTUP_HOME = $origRustup
    $env:RUNNER_NAME = 'windows-rustup-fallback'
    $env:CI_CACHE_ROOT = Join-Path $work 'fallback-cache'
    $env:GITHUB_ENV = Join-Path $work 'fallback.env'
    $env:GITHUB_PATH = Join-Path $work 'fallback.path'
    $env:GITHUB_OUTPUT = Join-Path $work 'fallback.output'
    $env:INPUT_CACHE_ROOT = $env:CI_CACHE_ROOT

    Reset-ActionFiles
    Invoke-Setup
    $fallbackOut = Get-Content -LiteralPath $env:GITHUB_OUTPUT -Raw
    if ($fallbackOut -notmatch 'rust_ready=true') { throw "fallback run was not ready: $fallbackOut" }
    $isolatedBin = Join-Path $env:CI_CACHE_ROOT 'windows-rustup-fallback/cargo/bin'
    $isolatedFallback = Join-Path $isolatedBin 'rustc.exe'
    if (-not (Test-Path -LiteralPath $isolatedFallback)) {
        throw 'fallback did not install an isolated rustc'
    }
    $pathLines = @(Get-Content -LiteralPath $env:GITHUB_PATH | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($pathLines -notcontains $isolatedBin) {
        throw ("fallback did not put the isolated Rust bin on PATH: {0}" -f ($pathLines -join ';'))
    }

    Import-GitHubEnv $env:GITHUB_ENV
    Import-GitHubPath $env:GITHUB_PATH
    $fallbackVersion = [string](& rustc --version)
    Write-Output ("fallback rustc: {0}" -f $fallbackVersion)
    if ($fallbackVersion -match '1\.99\.0-stub') {
        throw 'fallback left the broken rustup proxy in front of PATH'
    }

    Write-Output 'runner-env Windows rustup proxy self-test passed'
}
finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
