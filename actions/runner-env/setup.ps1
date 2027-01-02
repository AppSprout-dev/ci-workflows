# Per-runner cache isolation for Windows GitHub Actions runners.
# Compatible with Windows PowerShell 5.1 and PowerShell 7.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 defaults to TLS 1.0. GitHub and dot.net require TLS 1.2.
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
} catch {
    # PowerShell 7 uses the OS default; ignore if the property is unavailable.
}

function Convert-StrictBool {
    param([string]$Name, [string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) { return $false }
    switch ($Value.Trim().ToLowerInvariant()) {
        '1' { return $true }
        'true' { return $true }
        'yes' { return $true }
        'on' { return $true }
        '0' { return $false }
        'false' { return $false }
        'no' { return $false }
        'off' { return $false }
        default {
            throw ("runner-env: {0} must be true or false (aliases 1/yes/on and 0/no/off); got '{1}'" -f $Name, $Value)
        }
    }
}

function Add-Utf8Line {
    param([string]$Path, [string]$Line)
    $utf8 = New-Object System.Text.UTF8Encoding $false
    [System.IO.File]::AppendAllText($Path, ($Line + [Environment]::NewLine), $utf8)
}

function Add-GitHubEnv {
    param([string]$Key, [string]$Value)
    [System.Environment]::SetEnvironmentVariable($Key, $Value, 'Process')
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_ENV)) {
        Add-Utf8Line -Path $env:GITHUB_ENV -Line ("{0}={1}" -f $Key, $Value)
    }
}

function Add-GitHubPath {
    param([string]$Dir)
    $current = $env:PATH
    $parts = @()
    if (-not [string]::IsNullOrWhiteSpace($current)) {
        $parts = $current.Split([IO.Path]::PathSeparator)
    }
    if ($parts -notcontains $Dir) {
        $env:PATH = $Dir + [IO.Path]::PathSeparator + $current
    }
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_PATH)) {
        Add-Utf8Line -Path $env:GITHUB_PATH -Line $Dir
    }
}

function Write-ActionOutput {
    param([string]$Key, [string]$Value)
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_OUTPUT)) {
        Add-Utf8Line -Path $env:GITHUB_OUTPUT -Line ("{0}={1}" -f $Key, $Value)
    }
}

function Test-CommandExists {
    param([string]$Name)
    return [bool](Get-Command -Name $Name -ErrorAction SilentlyContinue)
}

function Test-SamePath {
    param([string]$Left, [string]$Right)
    if ([string]::IsNullOrWhiteSpace($Left) -or [string]::IsNullOrWhiteSpace($Right)) { return $false }
    $fullLeft = [IO.Path]::GetFullPath($Left)
    $fullRight = [IO.Path]::GetFullPath($Right)
    return [string]::Equals($fullLeft, $fullRight, [StringComparison]::OrdinalIgnoreCase)
}

function Test-NativeOk {
    param([string]$FilePath, [string[]]$ArgumentList)
    & $FilePath @ArgumentList | Out-Null
    return ($LASTEXITCODE -eq 0)
}

# True when rustc and cargo on PATH actually run in the current environment.
# rustup proxies can exist on PATH and still fail after RUSTUP_HOME is remapped.
function Test-RustUsableOnPath {
    if (-not ((Test-CommandExists 'rustc') -and (Test-CommandExists 'cargo'))) { return $false }
    if (-not (Test-NativeOk 'rustc' @('--version'))) { return $false }
    if (-not (Test-NativeOk 'cargo' @('--version'))) { return $false }
    if (-not [string]::IsNullOrWhiteSpace($rustComponents)) {
        foreach ($component in $rustComponents.Split(',')) {
            $name = $component.Trim()
            if ([string]::IsNullOrWhiteSpace($name)) { continue }
            if ($name -eq 'clippy') {
                if (-not (Test-NativeOk 'cargo' @('clippy', '--version'))) { return $false }
            } elseif (Test-CommandExists 'rustup') {
                $installed = & rustup component list --installed
                if ($LASTEXITCODE -ne 0) { return $false }
                if (-not ($installed | Where-Object { $_ -like "$name*" })) { return $false }
            }
        }
    }
    return $true
}

function Get-SanitizedRunnerKey {
    param([string]$Raw)
    if ([string]::IsNullOrWhiteSpace($Raw)) { $Raw = 'local-runner' }
    $key = [regex]::Replace($Raw, '[^A-Za-z0-9._-]+', '_')
    $key = $key.Trim('_')
    if ([string]::IsNullOrWhiteSpace($key) -or $key -eq '.' -or $key -eq '..') {
        return 'runner'
    }
    return $key
}

$wantRust = Convert-StrictBool 'rust' $env:INPUT_RUST
$wantPython = Convert-StrictBool 'python-uv' $env:INPUT_PYTHON_UV
$wantNode = Convert-StrictBool 'node' $env:INPUT_NODE
$wantDotnet = Convert-StrictBool 'dotnet' $env:INPUT_DOTNET
$pythonVersion = if ([string]::IsNullOrWhiteSpace($env:INPUT_PYTHON_VERSION)) { '3.12' } else { $env:INPUT_PYTHON_VERSION }
$dotnetChannel = if ([string]::IsNullOrWhiteSpace($env:INPUT_DOTNET_CHANNEL)) { '8.0' } else { $env:INPUT_DOTNET_CHANNEL.Trim() }
$rustComponents = if ($null -eq $env:INPUT_RUST_COMPONENTS) { '' } else { $env:INPUT_RUST_COMPONENTS }
$forceIsolation = Convert-StrictBool 'force-isolation' $env:INPUT_FORCE_ISOLATION
$maxWorkers = if ($null -eq $env:INPUT_MAX_WORKERS) { '' } else { $env:INPUT_MAX_WORKERS.Trim() }
$wantSlot = $wantRust
if (-not [string]::IsNullOrWhiteSpace($env:INPUT_CARGO_SLOT) -and $env:INPUT_CARGO_SLOT -ne 'auto') {
    $wantSlot = Convert-StrictBool 'cargo-slot' $env:INPUT_CARGO_SLOT
}
$skipMaintenance = Convert-StrictBool 'skip-cache-maintenance' $env:INPUT_SKIP_CACHE_MAINTENANCE
$cacheMaxGb = if ([string]::IsNullOrWhiteSpace($env:INPUT_CACHE_MAX_GB)) { '30' } else { $env:INPUT_CACHE_MAX_GB.Trim() }
if (-not [string]::IsNullOrWhiteSpace($maxWorkers) -and $maxWorkers -notmatch '^[1-9][0-9]*$') {
    throw ("runner-env: max-workers must be empty or an integer >= 1; got '{0}'" -f $maxWorkers)
}
if ($cacheMaxGb -notmatch '^[1-9][0-9]*$') {
    throw ("runner-env: cache-max-gb must be an integer >= 1; got '{0}'" -f $cacheMaxGb)
}

function Add-WorkerCap {
    if ([string]::IsNullOrWhiteSpace($maxWorkers)) { return }
    Add-GitHubEnv 'CARGO_BUILD_JOBS' $maxWorkers
    Add-GitHubEnv 'RUST_TEST_THREADS' $maxWorkers
    Add-GitHubEnv 'PYTEST_XDIST_AUTO_NUM_WORKERS' $maxWorkers
    Add-GitHubEnv 'DOTNET_PROCESSOR_COUNT' $maxWorkers
    Write-Output ("runner-env: max-workers={0} (CARGO_BUILD_JOBS, RUST_TEST_THREADS, PYTEST_XDIST_AUTO_NUM_WORKERS, DOTNET_PROCESSOR_COUNT)" -f $maxWorkers)
}

function Test-ForkPullRequest {
    if ($env:GITHUB_EVENT_NAME -ne 'pull_request') { return $false }
    if ($env:CI_FORK_PR -eq 'true') { return $true }
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_HEAD_REF_REPO) -and -not [string]::IsNullOrWhiteSpace($env:GITHUB_REPOSITORY) -and $env:GITHUB_HEAD_REF_REPO -ne $env:GITHUB_REPOSITORY) {
        return $true
    }
    return $false
}

$runnerEnvironment = $env:RUNNER_ENVIRONMENT
if (-not $forceIsolation -and $runnerEnvironment -eq 'github-hosted') {
    $rustReady = 'false'
    $pythonReady = 'false'
    $nodeReady = 'false'
    $dotnetReady = 'false'
    if (-not $wantRust -or ((Test-CommandExists 'rustc') -and (Test-CommandExists 'cargo'))) { $rustReady = 'true' }
    if (-not $wantPython -or (Test-CommandExists 'uv') -or (Test-CommandExists 'python') -or (Test-CommandExists 'python3')) { $pythonReady = 'true' }
    if (-not $wantNode -or (Test-CommandExists 'node')) { $nodeReady = 'true' }
    if (-not $wantDotnet -or (Test-CommandExists 'dotnet')) { $dotnetReady = 'true' }
    Add-WorkerCap
    Write-ActionOutput 'isolated' 'false'
    Write-ActionOutput 'warm' 'false'
    Write-ActionOutput 'runner_key' ''
    Write-ActionOutput 'cache_root' ''
    Write-ActionOutput 'local_cache' 'false'
    Write-ActionOutput 'github_cache' 'true'
    Write-ActionOutput 'cache_slot' ''
    Write-ActionOutput 'rust_ready' $rustReady
    Write-ActionOutput 'python_ready' $pythonReady
    Write-ActionOutput 'node_ready' $nodeReady
    Write-ActionOutput 'dotnet_ready' $dotnetReady
    Write-ActionOutput 'installs_skipped' 'true'
    Write-Output ("runner-env: GitHub-hosted no-op (use actions/cache). rust_ready={0} python_ready={1} node_ready={2} dotnet_ready={3}" -f $rustReady, $pythonReady, $nodeReady, $dotnetReady)
    exit 0
}

$runnerKey = Get-SanitizedRunnerKey $env:RUNNER_NAME
if (-not [string]::IsNullOrWhiteSpace($env:INPUT_CACHE_ROOT)) {
    $baseCacheRoot = $env:INPUT_CACHE_ROOT
} elseif (-not [string]::IsNullOrWhiteSpace($env:CI_CACHE_ROOT)) {
    $baseCacheRoot = $env:CI_CACHE_ROOT
} else {
    $homeDir = $env:USERPROFILE
    if ([string]::IsNullOrWhiteSpace($homeDir)) { $homeDir = $HOME }
    $baseCacheRoot = Join-Path $homeDir '.ci-cache'
}
$cacheRoot = Join-Path $baseCacheRoot $runnerKey
if (-not (Test-Path -LiteralPath $cacheRoot)) {
    New-Item -ItemType Directory -Path $cacheRoot | Out-Null
}
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'local-cache.ps1')
$script:SetupLock = Enter-CacheLock -CacheRoot $cacheRoot
trap {
    Stop-CacheCleanupChildren
    if ($null -ne $script:SetupLock) {
        $script:SetupLock.Dispose()
        $script:SetupLock = $null
    }
    break
}

# An unset bound inherits the one last enforced on this runner.
if ([string]::IsNullOrWhiteSpace($env:INPUT_CACHE_MAX_GB)) {
    $recordedSize = Read-CacheSize -CacheRoot $cacheRoot
    if ($null -ne $recordedSize -and $recordedSize.Budget -ge 1GB) {
        $cacheMaxGb = [string][int][Math]::Floor($recordedSize.Budget / 1GB)
    }
}

$forkScratch = ''
$cacheSlot = ''
$heldSlot = ''
if ($env:CI_CACHE_SLOT -and $env:CI_CACHE_CLAIM_TOKEN -and $env:CI_RUNNER_CACHE_ROOT -eq $cacheRoot -and
    ([string](Get-ClaimToken -CacheRoot $cacheRoot -Slot $env:CI_CACHE_SLOT)) -ceq [string]$env:CI_CACHE_CLAIM_TOKEN) {
    $heldSlot = [string]$env:CI_CACHE_SLOT
}
if (Test-ForkPullRequest) {
    $run = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }
    $job = if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }
    $forkScratch = Join-Path $cacheRoot ("untrusted/{0}-{1}" -f $run, $job)
    if (Test-Path -LiteralPath $forkScratch) {
        $forkScratch = "{0}-{1}" -f $forkScratch, (New-ClaimToken).Substring(0, 12)
    }
    if (-not (Test-Path -LiteralPath $forkScratch)) {
        New-Item -ItemType Directory -Path $forkScratch | Out-Null
    }
    Write-ScratchOwner -Scratch $forkScratch
    Write-Output ("runner-env: fork pull request uses scratch cache {0} and does not write the trusted runner cache" -f $forkScratch)
} else {
    if (-not $skipMaintenance) {
        Initialize-LocalCache -CacheRoot $cacheRoot -MaxGb ([int]$cacheMaxGb)
    }
    if ($heldSlot) {
        $cacheSlot = $heldSlot
    } elseif ($wantSlot) {
        $cacheSlot = Claim-TargetSlot -CacheRoot $cacheRoot
    } else {
        Write-Output 'runner-env: no Cargo target slot claimed; set rust or cargo-slot to true to claim one'
    }
}

function Get-LockfileKey {
    $names = @('uv.lock', 'poetry.lock', 'Pipfile.lock', 'requirements.txt')
    $roots = @()
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_WORKSPACE)) { $roots += $env:GITHUB_WORKSPACE }
    $roots += (Get-Location).Path
    $hasher = [System.Security.Cryptography.SHA256]::Create()
    $found = $false
    $chunks = New-Object System.Collections.Generic.List[byte]
    foreach ($name in $names) {
        foreach ($root in $roots) {
            $candidate = Join-Path $root $name
            if (Test-Path -LiteralPath $candidate) {
                $found = $true
                $bytes = [System.IO.File]::ReadAllBytes($candidate)
                $chunks.AddRange($bytes)
                break
            }
        }
    }
    if (-not $found) { return 'nolock' }
    $hash = $hasher.ComputeHash($chunks.ToArray())
    return ([BitConverter]::ToString($hash) -replace '-', '').Substring(0, 16).ToLowerInvariant()
}

# Probe Rust with the runner's original environment before CARGO_HOME/RUSTUP_HOME move.
$origRustupHome = $env:RUSTUP_HOME
$origRustupHomeSet = Test-Path Env:RUSTUP_HOME
$origRustUsable = $false
if (($wantRust -or -not $wantSlot) -and (Test-RustUsableOnPath)) {
    $origRustUsable = $true
    Write-Output 'runner-env: existing Rust is usable with the runner original environment'
}

if (-not [string]::IsNullOrWhiteSpace($forkScratch)) {
    $cargoHome = Join-Path $forkScratch 'cargo'
    $cargoTargetDir = Join-Path $forkScratch 'target'
    $uvCacheDir = Join-Path $forkScratch 'uv-cache'
    $pipCacheDir = Join-Path $forkScratch 'pip'
} else {
    $cargoHome = Join-Path $cacheRoot 'cargo'
    if (-not $cacheSlot) {
        $cargoTargetDir = ''
    } elseif ($cacheSlot -eq '0') {
        $cargoTargetDir = Join-Path $cacheRoot 'target'
    } elseif ($cacheSlot -match '^[1-3]$') {
        $cargoTargetDir = Join-Path $cacheRoot ("target-slot-{0}" -f $cacheSlot)
    } else {
        $cargoTargetDir = Join-Path $cacheRoot ("target-{0}" -f $cacheSlot)
    }
    $uvCacheDir = Join-Path $cacheRoot 'uv-cache'
    $pipCacheDir = Join-Path $cacheRoot 'pip'
}
if (-not [string]::IsNullOrWhiteSpace($forkScratch)) {
    $toolRoot = $forkScratch
} else {
    $toolRoot = $cacheRoot
}
$rustupHome = Join-Path $toolRoot 'rustup'
$venvKey = Get-LockfileKey
$uvProjectEnvironment = Join-Path $toolRoot ("venv-{0}-py{1}" -f $venvKey, $pythonVersion)
$uvToolDir = Join-Path $toolRoot 'uv-tools'
$uvToolBinDir = Join-Path $toolRoot 'uv-bin'
$uvPythonInstallDir = Join-Path $toolRoot 'uv-python'
$npmCache = Join-Path $toolRoot 'npm'
$yarnCache = Join-Path $toolRoot 'yarn'
$pnpmStore = Join-Path $toolRoot 'pnpm'
$nugetPackages = Join-Path $toolRoot 'nuget'
$nugetHttpCache = Join-Path $toolRoot 'nuget-http'
$dotnetCliHome = Join-Path $toolRoot 'dotnet-home'
$nodeHome = Join-Path $toolRoot 'node'
$dotnetHome = Join-Path $toolRoot 'dotnet'
$cargoBin = Join-Path $cargoHome 'bin'

@(
    $cacheRoot, $cargoHome, $rustupHome, $cargoTargetDir, $uvCacheDir, $uvProjectEnvironment, $uvToolDir,
    $uvToolBinDir, $uvPythonInstallDir, $pipCacheDir, $npmCache, $yarnCache,
    $pnpmStore, $nugetPackages, $nugetHttpCache, $dotnetCliHome, $nodeHome, $dotnetHome, $cargoBin
) | ForEach-Object {
    if ($_ -and -not (Test-Path -LiteralPath $_)) {
        New-Item -ItemType Directory -Path $_ | Out-Null
    }
}
# Marks the virtualenv as in use for eviction.
try { [IO.Directory]::SetLastWriteTimeUtc($uvProjectEnvironment, [DateTime]::UtcNow) } catch { }

$exportedCacheRoot = $cacheRoot
$exportedCacheBase = $baseCacheRoot
if (-not [string]::IsNullOrWhiteSpace($forkScratch)) {
    $exportedCacheRoot = $forkScratch
    $exportedCacheBase = $forkScratch
    $cacheSlot = 'fork'
}
Add-GitHubEnv 'CI_CACHE_ROOT' $exportedCacheBase
Add-GitHubEnv 'CI_RUNNER_KEY' $runnerKey
Add-GitHubEnv 'CI_RUNNER_CACHE_ROOT' $exportedCacheRoot
Add-GitHubEnv 'CI_CACHE_SLOT' $cacheSlot
$claimToken = ''
if ([string]::IsNullOrWhiteSpace($forkScratch)) {
    $claimToken = [string](Get-ClaimToken -CacheRoot $cacheRoot -Slot $cacheSlot)
}
Add-GitHubEnv 'CI_CACHE_CLAIM_TOKEN' $claimToken
Write-ActionOutput 'cache_claim_token' $claimToken
Add-GitHubEnv 'CI_CACHE_MAX_GB' $cacheMaxGb
Add-GitHubEnv 'CI_CACHE_MAINT_ID' (New-ClaimToken)
Add-GitHubEnv 'CI_CACHE_SKIP_MAINTENANCE' $(if ($skipMaintenance) { 'true' } else { 'false' })
Add-GitHubEnv 'CI_LOCAL_CACHE' 'true'
Write-ActionOutput 'cache_root' $exportedCacheRoot
Write-ActionOutput 'cache_slot' $cacheSlot
Write-ActionOutput 'isolated' 'true'
Add-WorkerCap
Add-GitHubEnv 'CARGO_HOME' $cargoHome
if ($cargoTargetDir) { Add-GitHubEnv 'CARGO_TARGET_DIR' $cargoTargetDir }
Add-GitHubEnv 'UV_CACHE_DIR' $uvCacheDir
Add-GitHubEnv 'UV_PROJECT_ENVIRONMENT' $uvProjectEnvironment
Add-GitHubEnv 'UV_TOOL_DIR' $uvToolDir
Add-GitHubEnv 'UV_TOOL_BIN_DIR' $uvToolBinDir
Add-GitHubEnv 'UV_PYTHON_INSTALL_DIR' $uvPythonInstallDir
Add-GitHubEnv 'PIP_CACHE_DIR' $pipCacheDir
Add-GitHubEnv 'NPM_CONFIG_CACHE' $npmCache
Add-GitHubEnv 'npm_config_cache' $npmCache
Add-GitHubEnv 'YARN_CACHE_FOLDER' $yarnCache
Add-GitHubEnv 'PNPM_STORE_DIR' $pnpmStore
Add-GitHubEnv 'NUGET_PACKAGES' $nugetPackages
Add-GitHubEnv 'NUGET_HTTP_CACHE_PATH' $nugetHttpCache
Add-GitHubEnv 'DOTNET_CLI_HOME' $dotnetCliHome
Add-GitHubEnv 'DOTNET_SKIP_FIRST_TIME_EXPERIENCE' '1'
Add-GitHubEnv 'DOTNET_NOLOGO' '1'
Add-GitHubEnv 'DOTNET_CLI_TELEMETRY_OPTOUT' '1'

# Record PATH toolchains before any isolated bin is prepended. An existing
# command is reused only when it still runs. runner-env never installs over it.
$pathHadRust = $false
if ($origRustUsable) {
    # Keep the original RUSTUP_HOME so rustup proxies still resolve. CARGO_HOME
    # stays isolated for the per-runner registry and git checkouts.
    if ($origRustupHomeSet) {
        $env:RUSTUP_HOME = $origRustupHome
    } else {
        Remove-Item Env:RUSTUP_HOME -ErrorAction SilentlyContinue
    }
}
if ($origRustUsable -and (Test-RustUsableOnPath)) {
    $pathHadRust = $true
    Write-Output 'runner-env: reusing existing Rust on PATH'
} else {
    # Existing rustup proxies are not usable once isolation remaps their homes,
    # or Rust was never usable. Fall back to the isolated toolchain.
    Add-GitHubEnv 'RUSTUP_HOME' $rustupHome
}
$pathHadUv = Test-CommandExists 'uv'
$pathHadNode = Test-CommandExists 'node'
$pathHadDotnet = Test-CommandExists 'dotnet'
$pathDotnetSource = ''
$pathDotnetVersion = ''
if ($pathHadDotnet) {
    $dotnetCmd = Get-Command -Name dotnet -ErrorAction SilentlyContinue
    if ($null -ne $dotnetCmd) { $pathDotnetSource = [string]$dotnetCmd.Source }
    try { $pathDotnetVersion = [string](& dotnet --version) } catch { $pathDotnetVersion = '' }
    Write-Output ("runner-env: reusing existing dotnet on PATH ({0}, version {1})" -f $pathDotnetSource, $pathDotnetVersion)
}

$stampFile = Join-Path $toolRoot '.runner-env-stamp'
$warm = 'false'
if (Test-Path -LiteralPath $stampFile) { $warm = 'true' }

$script:installsDone = $false

function Test-RustReady {
    if ($pathHadRust) {
        return (Test-RustUsableOnPath)
    }
    $rustupBin = Join-Path $cargoBin 'rustup.exe'
    $cargoExe = Join-Path $cargoBin 'cargo.exe'
    $rustcExe = Join-Path $cargoBin 'rustc.exe'
    if (-not ((Test-Path -LiteralPath $rustupBin) -and (Test-Path -LiteralPath $cargoExe) -and (Test-Path -LiteralPath $rustcExe))) {
        return $false
    }
    & $rustupBin --version | Out-Null
    if ($LASTEXITCODE -ne 0) { return $false }
    & $rustcExe --version | Out-Null
    if ($LASTEXITCODE -ne 0) { return $false }
    & $cargoExe --version | Out-Null
    if ($LASTEXITCODE -ne 0) { return $false }
    if (-not [string]::IsNullOrWhiteSpace($rustComponents)) {
        foreach ($component in $rustComponents.Split(',')) {
            $name = $component.Trim()
            if ([string]::IsNullOrWhiteSpace($name)) { continue }
            if ($name -eq 'clippy') {
                $clippy = Join-Path $cargoBin 'cargo-clippy.exe'
                if (-not (Test-Path -LiteralPath $clippy)) { return $false }
                & $cargoExe clippy --version | Out-Null
                if ($LASTEXITCODE -ne 0) { return $false }
            } else {
                $installed = & $rustupBin component list --installed
                if (-not ($installed | Where-Object { $_ -like "$name*" })) { return $false }
            }
        }
    }
    return $true
}

function Test-PythonReady {
    if ($pathHadUv) {
        & uv --version | Out-Null
        return ($LASTEXITCODE -eq 0)
    }
    $uvExe = Join-Path $uvToolBinDir 'uv.exe'
    if (-not (Test-Path -LiteralPath $uvExe)) { return $false }
    & $uvExe --version | Out-Null
    return ($LASTEXITCODE -eq 0)
}

function Test-NodeReady {
    if ($pathHadNode) {
        & node --version | Out-Null
        if ($LASTEXITCODE -eq 0) { return $true }
    }
    $nodeExe = Join-Path $nodeHome 'node.exe'
    if (Test-Path -LiteralPath $nodeExe) {
        & $nodeExe --version | Out-Null
        if ($LASTEXITCODE -eq 0) { return $true }
    }
    return $false
}

function Test-DotnetReady {
    if ($pathHadDotnet) {
        & dotnet --version | Out-Null
        if ($LASTEXITCODE -eq 0) { return $true }
    }
    $dotnetExe = Join-Path $dotnetHome 'dotnet.exe'
    if (Test-Path -LiteralPath $dotnetExe) {
        & $dotnetExe --version | Out-Null
        if ($LASTEXITCODE -eq 0) { return $true }
    }
    return $false
}

function Install-Rust {
    Write-Output ("runner-env: bootstrapping Rust into {0}" -f $cargoHome)
    $arch = $env:PROCESSOR_ARCHITECTURE
    $rustupUrl = 'https://win.rustup.rs/x86_64'
    if ($arch -eq 'ARM64') { $rustupUrl = 'https://win.rustup.rs/aarch64' }
    $installer = Join-Path $env:RUNNER_TEMP 'rustup-init.exe'
    if ([string]::IsNullOrWhiteSpace($env:RUNNER_TEMP)) {
        $installer = Join-Path $cacheRoot 'rustup-init.exe'
    }
    Invoke-WebRequest -Uri $rustupUrl -OutFile $installer -UseBasicParsing
    & $installer -y --no-modify-path --default-toolchain stable --profile minimal
    if ($LASTEXITCODE -ne 0) { throw "rustup-init failed with exit $LASTEXITCODE" }
    if (-not [string]::IsNullOrWhiteSpace($rustComponents)) {
        $rustupBin = Join-Path $cargoBin 'rustup.exe'
        foreach ($component in $rustComponents.Split(',')) {
            $name = $component.Trim()
            if ([string]::IsNullOrWhiteSpace($name)) { continue }
            & $rustupBin component add $name
            if ($LASTEXITCODE -ne 0) { throw "rustup component add $name failed" }
        }
    }
    $script:installsDone = $true
}

function Install-Uv {
    Write-Output ("runner-env: bootstrapping uv into {0}" -f $uvToolBinDir)
    $arch = $env:PROCESSOR_ARCHITECTURE
    $uvTarget = 'uv-x86_64-pc-windows-msvc.zip'
    if ($arch -eq 'ARM64') { $uvTarget = 'uv-aarch64-pc-windows-msvc.zip' }
    $zipPath = Join-Path $cacheRoot 'uv.zip'
    $extract = Join-Path $cacheRoot 'uv-extract'
    Invoke-WebRequest -Uri ("https://github.com/astral-sh/uv/releases/latest/download/{0}" -f $uvTarget) -OutFile $zipPath -UseBasicParsing
    if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extract -Force
    $uvFound = Get-ChildItem -LiteralPath $extract -Filter 'uv.exe' -Recurse | Select-Object -First 1
    if ($null -eq $uvFound) { throw 'uv.exe not found in downloaded archive' }
    Copy-Item -LiteralPath $uvFound.FullName -Destination (Join-Path $uvToolBinDir 'uv.exe') -Force
    $uvxFound = Get-ChildItem -LiteralPath $extract -Filter 'uvx.exe' -Recurse | Select-Object -First 1
    if ($null -ne $uvxFound) {
        Copy-Item -LiteralPath $uvxFound.FullName -Destination (Join-Path $uvToolBinDir 'uvx.exe') -Force
    }
    Remove-Item -LiteralPath $zipPath -Force
    Remove-Item -LiteralPath $extract -Recurse -Force
    $uvExe = Join-Path $uvToolBinDir 'uv.exe'
    & $uvExe python install $pythonVersion
    if ($LASTEXITCODE -ne 0) { throw "uv python install $pythonVersion failed" }
    $script:installsDone = $true
}

function Install-Node {
    Write-Output ("runner-env: bootstrapping Node into {0}" -f $nodeHome)
    $arch = $env:PROCESSOR_ARCHITECTURE
    $nodeArch = 'x64'
    if ($arch -eq 'ARM64') { $nodeArch = 'arm64' }
    $version = 'v22.14.0'
    $zipName = "node-$version-win-$nodeArch.zip"
    $zipPath = Join-Path $cacheRoot 'node.zip'
    $extract = Join-Path $cacheRoot 'node-extract'
    Invoke-WebRequest -Uri ("https://nodejs.org/dist/{0}/{1}" -f $version, $zipName) -OutFile $zipPath -UseBasicParsing
    if (Test-Path -LiteralPath $extract) { Remove-Item -LiteralPath $extract -Recurse -Force }
    Expand-Archive -LiteralPath $zipPath -DestinationPath $extract -Force
    $inner = Get-ChildItem -LiteralPath $extract | Select-Object -First 1
    if ($null -eq $inner) { throw 'Node archive was empty' }
    if (Test-Path -LiteralPath $nodeHome) { Remove-Item -LiteralPath $nodeHome -Recurse -Force }
    Move-Item -LiteralPath $inner.FullName -Destination $nodeHome
    Remove-Item -LiteralPath $zipPath -Force
    Remove-Item -LiteralPath $extract -Recurse -Force
    $script:installsDone = $true
}

$script:dotnetInstalled = $false

function Install-Dotnet {
    if ($pathHadDotnet) {
        throw 'runner-env: refusing to install .NET because dotnet is already on PATH'
    }
    if ([string]::IsNullOrWhiteSpace($dotnetChannel)) {
        throw 'runner-env: dotnet is missing and dotnet-channel is empty'
    }
    Write-Output ("runner-env: bootstrapping .NET SDK channel {0} into {1}" -f $dotnetChannel, $dotnetHome)
    $installer = Join-Path $cacheRoot 'dotnet-install.ps1'
    Invoke-WebRequest -Uri 'https://dot.net/v1/dotnet-install.ps1' -OutFile $installer -UseBasicParsing
    & $installer -Channel $dotnetChannel -InstallDir $dotnetHome -NoPath
    if ($LASTEXITCODE -ne 0 -and $null -ne $LASTEXITCODE) { throw "dotnet-install failed with exit $LASTEXITCODE" }
    $script:installsDone = $true
    $script:dotnetInstalled = $true
}

if ($wantRust -and -not (Test-RustReady)) { Install-Rust }
if ($wantPython -and -not (Test-PythonReady)) { Install-Uv }
if ($wantNode -and -not (Test-NodeReady)) { Install-Node }
if ($wantDotnet -and -not (Test-DotnetReady)) { Install-Dotnet }

# Prepend isolated toolchain bins only when PATH did not already provide them.
# Cache directories stay isolated either way.
if ($wantRust -and -not $pathHadRust) { Add-GitHubPath $cargoBin }
if ($wantPython -and -not $pathHadUv) { Add-GitHubPath $uvToolBinDir }
if ($wantNode -and -not $pathHadNode) { Add-GitHubPath $nodeHome }
if ($wantDotnet -and -not $pathHadDotnet) { Add-GitHubPath $dotnetHome }

# Fail only when this invocation would replace an SDK that was already on PATH.
# A later call in the same job may see this runner's own isolated dotnet, and a
# job that did not request .NET must not fail just because an isolated SDK exists.
if ($wantDotnet -and $pathHadDotnet) {
    $isolatedDotnet = Join-Path $dotnetHome 'dotnet.exe'
    if (Test-SamePath $pathDotnetSource $isolatedDotnet) {
        Write-Output ("runner-env: reusing this runner isolated dotnet ({0})" -f $pathDotnetSource)
    } else {
        $dotnetAfter = Get-Command -Name dotnet -ErrorAction SilentlyContinue
        $afterSource = ''
        if ($null -ne $dotnetAfter) { $afterSource = [string]$dotnetAfter.Source }
        $afterVersion = ''
        try { $afterVersion = [string](& dotnet --version) } catch { $afterVersion = '' }
        if ($pathDotnetSource -and $afterSource -and -not (Test-SamePath $afterSource $pathDotnetSource)) {
            throw ("runner-env: existing dotnet was replaced ({0} -> {1})" -f $pathDotnetSource, $afterSource)
        }
        if ($pathDotnetVersion -and $afterVersion -and ($afterVersion -ne $pathDotnetVersion)) {
            throw ("runner-env: existing dotnet version changed ({0} -> {1})" -f $pathDotnetVersion, $afterVersion)
        }
        if ($script:dotnetInstalled) {
            throw 'runner-env: isolated SDK was installed even though dotnet was already on PATH'
        }
    }
}

$rustReady = 'true'
$pythonReady = 'true'
$nodeReady = 'true'
$dotnetReady = 'true'
if ($wantRust) { if (Test-RustReady) { $rustReady = 'true' } else { $rustReady = 'false' } }
if ($wantPython) { if (Test-PythonReady) { $pythonReady = 'true' } else { $pythonReady = 'false' } }
if ($wantNode) { if (Test-NodeReady) { $nodeReady = 'true' } else { $nodeReady = 'false' } }
if ($wantDotnet) { if (Test-DotnetReady) { $dotnetReady = 'true' } else { $dotnetReady = 'false' } }

if ($wantRust -and $rustReady -ne 'true') { throw 'runner-env: Rust was requested but is not ready' }
if ($wantPython -and $pythonReady -ne 'true') { throw 'runner-env: python-uv was requested but is not ready' }
if ($wantNode -and $nodeReady -ne 'true') { throw 'runner-env: Node was requested but is not ready' }
if ($wantDotnet -and $dotnetReady -ne 'true') { throw 'runner-env: dotnet was requested but is not ready' }

$installsSkipped = 'false'
if (-not $script:installsDone) { $installsSkipped = 'true' }
if ($warm -eq 'true' -and $installsSkipped -ne 'true') { $warm = 'false' }

@(
    "runner_key=$runnerKey"
    "cache_root=$exportedCacheRoot"
    "rust=$wantRust"
    "python_uv=$wantPython"
    "node=$wantNode"
    "dotnet=$wantDotnet"
) | Set-Content -LiteralPath $stampFile -Encoding utf8

Write-ActionOutput 'isolated' 'true'
Write-ActionOutput 'warm' $warm
Write-ActionOutput 'runner_key' $runnerKey
Write-ActionOutput 'cache_root' $exportedCacheRoot
Write-ActionOutput 'local_cache' 'true'
Write-ActionOutput 'github_cache' 'false'
Write-ActionOutput 'cache_slot' $cacheSlot
Write-ActionOutput 'rust_ready' $rustReady
Write-ActionOutput 'python_ready' $pythonReady
Write-ActionOutput 'node_ready' $nodeReady
Write-ActionOutput 'dotnet_ready' $dotnetReady
Write-ActionOutput 'installs_skipped' $installsSkipped

Write-Output ("runner-env runner_key={0} cache_root={1} isolated=true warm={2} installs_skipped={3} rust_ready={4} python_ready={5} node_ready={6} dotnet_ready={7}" -f `
    $runnerKey, $exportedCacheRoot, $warm, $installsSkipped, $rustReady, $pythonReady, $nodeReady, $dotnetReady)
