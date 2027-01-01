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

function Test-IsSharingViolation {
    param($ErrorRecord)
    $ex = $ErrorRecord.Exception
    while ($null -ne $ex) {
        if ($ex -is [System.IO.IOException]) { return $true }
        $ex = $ex.InnerException
    }
    return $false
}

function Enter-CacheLock {
    param([string]$CacheRoot)
    if (-not (Test-Path -LiteralPath $CacheRoot)) {
        New-Item -ItemType Directory -Path $CacheRoot | Out-Null
    }
    $lockPath = Join-Path $CacheRoot '.setup.lock'
    while ($true) {
        try {
            return [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        } catch {
            if (-not (Test-IsSharingViolation $_)) { throw }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Get-ProcessStartId {
    param([int]$ProcessId)
    try {
        $proc = Get-Process -Id $ProcessId -ErrorAction Stop
        return $proc.StartTime.ToUniversalTime().Ticks.ToString()
    } catch {
        return ''
    }
}

function Get-UnixParentPid {
    param([int]$ProcessId)
    $statusPath = "/proc/{0}/status" -f $ProcessId
    if (-not (Test-Path -LiteralPath $statusPath)) { return 0 }
    foreach ($line in Get-Content -LiteralPath $statusPath) {
        if ($line -match '^PPid:\s+(\d+)') { return [int]$Matches[1] }
    }
    return 0
}

function Get-ClaimOwnerPid {
    $currentId = $PID
    $seen = @{}
    if (Test-Path -LiteralPath '/proc') {
        while ($currentId -gt 1 -and -not $seen.ContainsKey($currentId)) {
            $seen[$currentId] = $true
            $cmdPath = "/proc/{0}/cmdline" -f $currentId
            if (Test-Path -LiteralPath $cmdPath) {
                $cmd = [IO.File]::ReadAllText($cmdPath).Replace([char]0, ' ')
                if ($cmd -match 'Runner\.Worker|runner\.worker') {
                    return [int]$currentId
                }
            }
            $parent = Get-UnixParentPid -ProcessId $currentId
            if ($parent -le 1) { break }
            $currentId = $parent
        }
    } else {
        while ($currentId -gt 0 -and -not $seen.ContainsKey($currentId)) {
            $seen[$currentId] = $true
            $proc = $null
            try {
                $proc = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId={0}" -f $currentId) -ErrorAction Stop
            } catch {
                break
            }
            if ($null -eq $proc) { break }
            if ([string]$proc.Name -match 'Runner\.Worker') {
                return [int]$proc.ProcessId
            }
            if (-not $proc.ParentProcessId -or [int]$proc.ParentProcessId -le 0) { break }
            $currentId = [int]$proc.ParentProcessId
        }
        try {
            $self = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId={0}" -f $PID) -ErrorAction Stop
            if ($self -and $self.ParentProcessId -gt 0) {
                return [int]$self.ParentProcessId
            }
        } catch {
        }
    }
    try {
        $selfProc = Get-Process -Id $PID -ErrorAction Stop
        if ($selfProc.Parent -and $selfProc.Parent.Id -gt 0) {
            return [int]$selfProc.Parent.Id
        }
    } catch {
    }
    return $PID
}

function Get-ClaimOwnerLine {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $ownerPid = Get-ClaimOwnerPid
    $start = Get-ProcessStartId -ProcessId $ownerPid
    if ([string]::IsNullOrWhiteSpace($start)) { $start = '0' }
    $run = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }
    $job = if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }
    return ("{0} {1} {2} {3} {4}" -f $run, $job, $now, $ownerPid, $start)
}

function Test-OwnerLive {
    param([string]$OwnerFile)
    if (-not (Test-Path -LiteralPath $OwnerFile)) { return $false }
    $parts = (Get-Content -LiteralPath $OwnerFile -Raw).Trim().Split(' ')
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if ($parts.Length -ge 4) {
        $ownerPid = 0
        [void][int]::TryParse($parts[3], [ref]$ownerPid)
        if ($ownerPid -gt 0) {
            try {
                $proc = Get-Process -Id $ownerPid -ErrorAction Stop
                if ($parts.Length -ge 5 -and $parts[4] -ne '0') {
                    $start = $proc.StartTime.ToUniversalTime().Ticks.ToString()
                    if ($start -ne $parts[4]) { return $false }
                }
                return $true
            } catch {
                return $false
            }
        }
    }
    if ($parts.Length -ge 3) {
        $started = 0
        [void][int64]::TryParse($parts[2], [ref]$started)
        if ($started -gt 0 -and ($now - $started) -le 21600) { return $true }
    }
    return $false
}

function Remove-StaleClaims {
    param([string]$CacheRoot)
    $claims = Join-Path $CacheRoot 'target-claims'
    if (-not (Test-Path -LiteralPath $claims)) { return }
    Get-ChildItem -LiteralPath $claims -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $ownerFile = Join-Path $_.FullName 'owner'
        if (-not (Test-OwnerLive -OwnerFile $ownerFile)) {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function Remove-AbandonedScratch {
    param([string]$CacheRoot)
    $scratch = Join-Path $CacheRoot 'untrusted'
    if (-not (Test-Path -LiteralPath $scratch)) { return }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    Get-ChildItem -LiteralPath $scratch -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $ownerFile = Join-Path $_.FullName 'owner'
        if ((Test-Path -LiteralPath $ownerFile) -and (Test-OwnerLive -OwnerFile $ownerFile)) {
            return
        }
        if (-not (Test-Path -LiteralPath $ownerFile)) {
            $mtime = [DateTimeOffset]::new($_.LastWriteTimeUtc).ToUnixTimeSeconds()
            if (($now - $mtime) -le 21600) { return }
        }
        Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Write-ScratchOwner {
    param([string]$Scratch)
    if (-not (Test-Path -LiteralPath $Scratch)) {
        New-Item -ItemType Directory -Path $Scratch | Out-Null
    }
    Set-Content -LiteralPath (Join-Path $Scratch 'owner') -Value (Get-ClaimOwnerLine) -Encoding ascii
}

function Test-SlotClaimed {
    param([string]$CacheRoot, [string]$Slot)
    $claim = Join-Path $CacheRoot ("target-claims/slot-{0}" -f $Slot)
    if (-not (Test-Path -LiteralPath $claim)) { return $false }
    if (Test-OwnerLive -OwnerFile (Join-Path $claim 'owner')) { return $true }
    Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction SilentlyContinue
    return $false
}

function Test-OverflowActive {
    param([string]$CacheRoot, [string]$DirName)
    $slot = $DirName -replace '^target-', ''
    $claim = Join-Path $CacheRoot ("target-claims/{0}" -f $slot)
    if (-not (Test-Path -LiteralPath $claim)) { return $false }
    if (Test-OwnerLive -OwnerFile (Join-Path $claim 'owner')) { return $true }
    Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction SilentlyContinue
    return $false
}

function Claim-TargetSlot {
    param([string]$CacheRoot)
    $claims = Join-Path $CacheRoot 'target-claims'
    if (-not (Test-Path -LiteralPath $claims)) {
        New-Item -ItemType Directory -Path $claims | Out-Null
    }
    Remove-StaleClaims -CacheRoot $CacheRoot
    foreach ($i in 0, 1, 2, 3) {
        $claim = Join-Path $claims ("slot-{0}" -f $i)
        try {
            New-Item -ItemType Directory -Path $claim -ErrorAction Stop | Out-Null
            Set-Content -LiteralPath (Join-Path $claim 'owner') -Value (Get-ClaimOwnerLine) -Encoding ascii
            return [string]$i
        } catch {
            if ((Test-Path -LiteralPath $claim) -and -not (Test-OwnerLive -OwnerFile (Join-Path $claim 'owner'))) {
                Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction SilentlyContinue
                try {
                    New-Item -ItemType Directory -Path $claim -ErrorAction Stop | Out-Null
                    Set-Content -LiteralPath (Join-Path $claim 'owner') -Value (Get-ClaimOwnerLine) -Encoding ascii
                    return [string]$i
                } catch {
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
    Set-Content -LiteralPath (Join-Path $overflowClaim 'owner') -Value (Get-ClaimOwnerLine) -Encoding ascii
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
    Remove-StaleClaims -CacheRoot $CacheRoot
    Remove-AbandonedScratch -CacheRoot $CacheRoot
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
