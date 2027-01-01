# Persistent per-runner local cache helpers for Windows.
# Compatible with Windows PowerShell 5.1 and PowerShell 7.

function Get-CacheBytes {
    param([string]$Root)
    if (-not (Test-Path -LiteralPath $Root)) { return [int64]0 }
    $sum = [int64]0
    Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $sum += $_.Length
    }
    return $sum
}

function Enter-CacheLock {
    param([string]$CacheRoot)
    if (-not (Test-Path -LiteralPath $CacheRoot)) {
        New-Item -ItemType Directory -Path $CacheRoot | Out-Null
    }
    $lockPath = Join-Path $CacheRoot '.setup.lock'
    $deadline = [DateTime]::UtcNow.AddMinutes(10)
    while ($true) {
        try {
            return [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        } catch {
            if ([DateTime]::UtcNow -gt $deadline) { throw }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Test-SlotClaimed {
    param([string]$CacheRoot, [string]$Slot)
    return Test-Path -LiteralPath (Join-Path $CacheRoot ("target-claims/slot-{0}" -f $Slot))
}

function Test-OverflowActive {
    param([string]$CacheRoot, [string]$DirName)
    $slot = $DirName -replace '^target-', ''
    $claim = Join-Path $CacheRoot ("target-claims/{0}" -f $slot)
    if (-not (Test-Path -LiteralPath $claim)) { return $false }
    $ownerFile = Join-Path $claim 'owner'
    if (Test-Path -LiteralPath $ownerFile) {
        $parts = (Get-Content -LiteralPath $ownerFile -Raw).Trim().Split(' ')
        if ($parts.Length -ge 3) {
            $started = 0
            [void][int64]::TryParse($parts[2], [ref]$started)
            $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            if ($started -gt 0 -and ($now - $started) -gt 21600) {
                Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction SilentlyContinue
                return $false
            }
        }
    }
    return $true
}

function Claim-TargetSlot {
    param([string]$CacheRoot)
    $claims = Join-Path $CacheRoot 'target-claims'
    if (-not (Test-Path -LiteralPath $claims)) {
        New-Item -ItemType Directory -Path $claims | Out-Null
    }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    foreach ($i in 0, 1, 2, 3) {
        $claim = Join-Path $claims ("slot-{0}" -f $i)
        try {
            New-Item -ItemType Directory -Path $claim -ErrorAction Stop | Out-Null
            $owner = "{0} {1} {2}" -f $(if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }), $(if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }), $now
            Set-Content -LiteralPath (Join-Path $claim 'owner') -Value $owner -Encoding ascii
            return [string]$i
        } catch {
            $ownerFile = Join-Path $claim 'owner'
            if (Test-Path -LiteralPath $ownerFile) {
                $parts = (Get-Content -LiteralPath $ownerFile -Raw).Trim().Split(' ')
                if ($parts.Length -ge 3) {
                    $started = 0
                    [void][int64]::TryParse($parts[2], [ref]$started)
                    if ($started -gt 0 -and ($now - $started) -gt 21600) {
                        Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction SilentlyContinue
                        try {
                            New-Item -ItemType Directory -Path $claim -ErrorAction Stop | Out-Null
                            $owner = "{0} {1} {2}" -f $(if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }), $(if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }), $now
                            Set-Content -LiteralPath (Join-Path $claim 'owner') -Value $owner -Encoding ascii
                            return [string]$i
                        } catch {
                        }
                    }
                }
            }
        }
    }
    $run = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }
    $job = if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }
    $overflow = "overflow-{0}-{1}" -f $run, $job
    $overflowClaim = Join-Path $claims $overflow
    if (-not (Test-Path -LiteralPath $overflowClaim)) {
        New-Item -ItemType Directory -Path $overflowClaim | Out-Null
    }
    $owner = "{0} {1} {2}" -f $run, $job, $now
    Set-Content -LiteralPath (Join-Path $overflowClaim 'owner') -Value $owner -Encoding ascii
    return $overflow
}

function Release-TargetSlot {
    param([string]$CacheRoot, [string]$Slot)
    if ([string]::IsNullOrWhiteSpace($CacheRoot) -or [string]::IsNullOrWhiteSpace($Slot)) { return }
    if ($Slot -match '^[0-3]$') {
        $claim = Join-Path $CacheRoot ("target-claims/slot-{0}" -f $Slot)
        if (Test-Path -LiteralPath $claim) {
            Remove-Item -LiteralPath $claim -Recurse -Force
        }
        return
    }
    if ($Slot -like 'overflow-*') {
        $dir = Join-Path $CacheRoot ("target-{0}" -f $Slot)
        if (Test-Path -LiteralPath $dir) {
            Remove-Item -LiteralPath $dir -Recurse -Force
        }
        $claim = Join-Path $CacheRoot ("target-claims/{0}" -f $Slot)
        if (Test-Path -LiteralPath $claim) {
            Remove-Item -LiteralPath $claim -Recurse -Force
        }
    }
}

function Maintain-LocalCache {
    param([string]$CacheRoot, [int]$MaxGb = 30)
    if (-not (Test-Path -LiteralPath $CacheRoot)) { return }
    $maxBytes = [int64]$MaxGb * 1GB
    $size = Get-CacheBytes $CacheRoot
    if ($size -le $maxBytes) {
        Write-Output ("local-cache: size={0} budget={1} cleanup=skipped" -f $size, $maxBytes)
        return
    }
    Write-Output ("local-cache: size={0} budget={1} cleanup=start" -f $size, $maxBytes)
    Get-ChildItem -LiteralPath $CacheRoot -Directory -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -like 'target-overflow-*'
    } | ForEach-Object {
        if (-not (Test-OverflowActive -CacheRoot $CacheRoot -DirName $_.Name)) {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    foreach ($slot in 1, 2, 3) {
        if (Test-SlotClaimed -CacheRoot $CacheRoot -Slot ([string]$slot)) { continue }
        $slotDir = Join-Path $CacheRoot ("target-slot-{0}" -f $slot)
        if (Test-Path -LiteralPath $slotDir) {
            Remove-Item -LiteralPath $slotDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $target = Join-Path $CacheRoot 'target'
    $slot0Claimed = Test-SlotClaimed -CacheRoot $CacheRoot -Slot '0'
    if ((Test-Path -LiteralPath $target) -and -not $slot0Claimed) {
        Get-ChildItem -LiteralPath $target -Recurse -Directory -Filter 'incremental' -ErrorAction SilentlyContinue | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $size = Get-CacheBytes $CacheRoot
    if ($size -gt $maxBytes) {
        foreach ($rel in @('uv-cache', 'pip', 'cargo\registry\src')) {
            $dir = Join-Path $CacheRoot $rel
            if (-not (Test-Path -LiteralPath $dir)) { continue }
            Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue |
                Sort-Object LastWriteTimeUtc |
                ForEach-Object {
                    if ((Get-CacheBytes $CacheRoot) -le $maxBytes) { return }
                    Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
                }
        }
    }
    $size = Get-CacheBytes $CacheRoot
    if ($size -gt $maxBytes -and (Test-Path -LiteralPath $target) -and -not $slot0Claimed) {
        Get-ChildItem -LiteralPath $target -Force -ErrorAction SilentlyContinue | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $size = Get-CacheBytes $CacheRoot
    Write-Output ("local-cache: size={0} budget={1} cleanup=done" -f $size, $maxBytes)
}
