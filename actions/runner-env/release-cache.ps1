# Release the cargo target slot claimed by runner-env and enforce the size bound.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
. (Join-Path $here 'local-cache.ps1')

$cacheRoot = $env:CI_RUNNER_CACHE_ROOT
$slot = $env:CI_CACHE_SLOT
$token = [string]$env:CI_CACHE_CLAIM_TOKEN
$maxGb = 30
if (-not [string]::IsNullOrWhiteSpace($env:CI_CACHE_MAX_GB)) {
    $parsed = 0
    if ([int]::TryParse($env:CI_CACHE_MAX_GB, [ref]$parsed) -and $parsed -ge 1) {
        $maxGb = $parsed
    }
}

if ([string]::IsNullOrWhiteSpace($cacheRoot)) {
    Write-Output 'release-cache: no isolated cache root; nothing to release'
    exit 0
}

$normalized = $cacheRoot.Replace('\', '/')
if ($slot -eq 'fork' -or $normalized -like '*/untrusted/*') {
    if (Test-Path -LiteralPath $cacheRoot) {
        Remove-Item -LiteralPath $cacheRoot -Recurse -Force
    }
    Write-Output ("release-cache: removed fork scratch {0}" -f $cacheRoot)
    exit 0
}

$lock = $null
try {
    $lock = Enter-CacheLock -CacheRoot $cacheRoot
    Release-TargetSlot -CacheRoot $cacheRoot -Slot $slot -Token $token
    if ($env:CI_CACHE_SKIP_MAINTENANCE -eq 'true') {
        Write-Output 'local-cache: cleanup=skipped reason=skip-cache-maintenance'
    } elseif (Test-ReleaseCanSkip -CacheRoot $cacheRoot -MaxGb $maxGb -Slot $slot) {
        Write-Output ("local-cache: size={0} cleanup=skipped reason=recently-measured" -f (Read-CacheSize -CacheRoot $cacheRoot).Size)
    } else {
        Maintain-LocalCache -CacheRoot $cacheRoot -MaxGb $maxGb
    }
    Write-Output ("release-cache: released slot={0} cache_root={1}" -f $(if ($slot) { $slot } else { 'none' }), $cacheRoot)
} catch {
    try {
        Release-TargetSlotUnlocked -CacheRoot $cacheRoot -Slot $slot -Token $token
    } catch {
    }
    throw
} finally {
    Stop-CacheCleanupChildren
    if ($null -ne $lock) { $lock.Dispose() }
}
