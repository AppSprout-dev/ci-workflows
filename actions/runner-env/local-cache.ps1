# Persistent per-runner local cache helpers for Windows.
# Compatible with Windows PowerShell 5.1 and PowerShell 7.

function Test-CacheUnix {
    return ($env:OS -ne 'Windows_NT')
}

function ConvertTo-CacheProcessArgument {
    param([string]$Value)
    if ([string]::IsNullOrEmpty($Value)) { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    return '"' + ($Value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
}

function Invoke-CacheToolBytes {
    param([string]$FileName, [string[]]$ArgumentList)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FileName
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $argListProp = $psi.GetType().GetProperty('ArgumentList')
    if ($null -ne $argListProp) {
        $list = $argListProp.GetValue($psi, $null)
        foreach ($arg in $ArgumentList) { [void]$list.Add($arg) }
    } else {
        $quoted = foreach ($arg in $ArgumentList) { ConvertTo-CacheProcessArgument -Value $arg }
        $psi.Arguments = [string]::Join(' ', $quoted)
    }
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $ms = New-Object System.IO.MemoryStream
    $proc.StandardOutput.BaseStream.CopyTo($ms)
    [void]$proc.StandardError.ReadToEnd()
    $proc.WaitForExit()
    return @{
        ExitCode = $proc.ExitCode
        Bytes = $ms.ToArray()
    }
}

function Split-CacheNulRecords {
    param([byte[]]$Bytes)
    $records = New-Object System.Collections.Generic.List[string]
    if ($null -eq $Bytes -or $Bytes.Length -eq 0) { return $records }
    $start = 0
    for ($i = 0; $i -le $Bytes.Length; $i++) {
        if ($i -eq $Bytes.Length -or $Bytes[$i] -eq 0) {
            if ($i -gt $start) {
                $records.Add([System.Text.Encoding]::UTF8.GetString($Bytes, $start, $i - $start)) | Out-Null
            }
            $start = $i + 1
        }
    }
    return $records
}

function ConvertFrom-CacheFindRecord {
    param([string]$Record)
    $sep = [char]0x1F
    $first = $Record.IndexOf($sep)
    if ($first -lt 1) { return $null }
    $second = $Record.IndexOf($sep, $first + 1)
    if ($second -lt 0) { return $null }
    $third = $Record.IndexOf($sep, $second + 1)
    if ($third -lt 0) { return $null }
    $id = $Record.Substring(0, $first)
    $sizeText = $Record.Substring($first + 1, $second - $first - 1)
    $mtimeText = $Record.Substring($second + 1, $third - $second - 1)
    $path = $Record.Substring($third + 1)
    $mtime = 0.0
    if (-not [double]::TryParse($mtimeText, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$mtime)) {
        $mtime = 0.0
    }
    $length = [int64]0
    if (-not [int64]::TryParse($sizeText, [ref]$length)) { return $null }
    if ([string]::IsNullOrWhiteSpace($id) -or [string]::IsNullOrWhiteSpace($path)) { return $null }
    return [pscustomobject]@{
        Path = $path
        Length = $length
        Mtime = $mtime
        Id = $id
    }
}

function Get-UnixCacheFileRecords {
    param([string]$Root)
    $records = New-Object System.Collections.Generic.List[object]
    # One find process for the whole tree. GNU find -printf is a single bulk
    # metadata call. macOS find has no -printf, so the fallback is one find
    # plus batched stat, never one process per file.
    $gnu = $null
    try {
        $gnu = Invoke-CacheToolBytes -FileName 'find' -ArgumentList @(
            $Root, '-type', 'f', '-printf', '%D:%i\037%s\037%T@\037%p\0'
        )
    } catch {
        $gnu = $null
    }
    if ($null -ne $gnu -and $gnu.ExitCode -eq 0) {
        foreach ($raw in (Split-CacheNulRecords -Bytes $gnu.Bytes)) {
            $parsed = ConvertFrom-CacheFindRecord -Record $raw
            if ($null -ne $parsed) { $records.Add($parsed) | Out-Null }
        }
        return $records
    }
    $listed = $null
    try {
        $listed = Invoke-CacheToolBytes -FileName 'find' -ArgumentList @($Root, '-type', 'f', '-print0')
    } catch {
        return $records
    }
    if ($null -eq $listed -or $listed.ExitCode -ne 0) { return $records }
    $paths = @(Split-CacheNulRecords -Bytes $listed.Bytes)
    if ($paths.Count -eq 0) { return $records }
    $sep = [string][char]0x1F
    $statFormat = '%d:%i' + $sep + '%z' + $sep + '%m' + $sep + '%N'
    $statFlag = '-f'
    if (Test-Path -LiteralPath '/proc') {
        $statFormat = '%d:%i' + $sep + '%s' + $sep + '%Y' + $sep + '%n'
        $statFlag = '-c'
    }
    $batchSize = 200
    for ($offset = 0; $offset -lt $paths.Count; $offset += $batchSize) {
        $take = [Math]::Min($batchSize, $paths.Count - $offset)
        $batch = New-Object System.Collections.Generic.List[string]
        $batch.Add($statFlag) | Out-Null
        $batch.Add($statFormat) | Out-Null
        $batch.Add('--') | Out-Null
        for ($i = 0; $i -lt $take; $i++) { $batch.Add($paths[$offset + $i]) | Out-Null }
        $statOut = Invoke-CacheToolBytes -FileName 'stat' -ArgumentList $batch.ToArray()
        if ($statOut.ExitCode -ne 0) { continue }
        $text = [System.Text.Encoding]::UTF8.GetString($statOut.Bytes)
        foreach ($line in ($text -split "`n")) {
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            $parsed = ConvertFrom-CacheFindRecord -Record $line.TrimEnd("`r")
            if ($null -ne $parsed) { $records.Add($parsed) | Out-Null }
        }
    }
    return $records
}

function Initialize-WindowsCacheFileId {
    if ('CiCacheFileId' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CiCacheFileId {
    [StructLayout(LayoutKind.Sequential)]
    public struct BY_HANDLE_FILE_INFORMATION {
        public uint FileAttributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh;
        public uint FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh;
        public uint FileIndexLow;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateFile(string lpFileName, uint dwDesiredAccess, uint dwShareMode, IntPtr lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes, IntPtr hTemplateFile);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetFileInformationByHandle(IntPtr hFile, out BY_HANDLE_FILE_INFORMATION lpFileInformation);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);
    public static string ReadId(string path) {
        IntPtr handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0, IntPtr.Zero);
        if (handle == new IntPtr(-1)) { return path; }
        try {
            BY_HANDLE_FILE_INFORMATION info;
            if (!GetFileInformationByHandle(handle, out info)) { return path; }
            return info.VolumeSerialNumber.ToString() + ":" + info.FileIndexHigh.ToString() + ":" + info.FileIndexLow.ToString();
        } finally {
            CloseHandle(handle);
        }
    }
}
'@
}

function Get-WindowsCacheFileId {
    param([string]$Path)
    # In-process Win32 file index. No helper process. If the handle cannot be
    # read, the path is the identity, so each hardlink is counted at full size.
    try {
        Initialize-WindowsCacheFileId
        return [CiCacheFileId]::ReadId($Path)
    } catch {
        return $Path
    }
}

function Get-CacheFileRecords {
    param([string]$Root)
    $records = New-Object System.Collections.Generic.List[object]
    if (-not (Test-Path -LiteralPath $Root)) { return $records }
    if (Test-CacheUnix) {
        return (Get-UnixCacheFileRecords -Root $Root)
    }
    Get-ChildItem -LiteralPath $Root -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
        $records.Add([pscustomobject]@{
            Path = $_.FullName
            Length = [int64]$_.Length
            Mtime = $_.LastWriteTimeUtc
            Id = Get-WindowsCacheFileId -Path $_.FullName
        }) | Out-Null
    }
    return $records
}

function Measure-CacheRecords {
    param($Records)
    $sum = [int64]0
    $seen = @{}
    foreach ($record in $Records) {
        if ($seen.ContainsKey($record.Id)) { continue }
        $seen[$record.Id] = $true
        $sum += [int64]$record.Length
    }
    return $sum
}

function Get-CacheBytes {
    param([string]$Root)
    if (-not (Test-Path -LiteralPath $Root)) { return [int64]0 }
    if (Test-CacheUnix) {
        try {
            $du = Invoke-CacheToolBytes -FileName 'du' -ArgumentList @('-sb', $Root)
            if ($du.ExitCode -eq 0) {
                $text = [System.Text.Encoding]::UTF8.GetString($du.Bytes).Trim()
                $first = ($text -split '\s+')[0]
                $parsed = [int64]0
                if ([int64]::TryParse($first, [ref]$parsed)) { return $parsed }
            }
        } catch {
        }
    }
    return (Measure-CacheRecords -Records (Get-CacheFileRecords -Root $Root))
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

function Get-SetupLockTimeoutSec {
    $raw = $env:CI_SETUP_LOCK_TIMEOUT_SEC
    $parsed = 0
    if (-not [string]::IsNullOrWhiteSpace($raw) -and [int]::TryParse($raw, [ref]$parsed) -and $parsed -ge 1) {
        return $parsed
    }
    return 7200
}

function Get-SetupLockLogSec {
    $raw = $env:CI_SETUP_LOCK_LOG_SEC
    $parsed = 0
    if (-not [string]::IsNullOrWhiteSpace($raw) -and [int]::TryParse($raw, [ref]$parsed) -and $parsed -ge 1) {
        return $parsed
    }
    return 15
}

function Enter-CacheLock {
    param([string]$CacheRoot)
    if (-not (Test-Path -LiteralPath $CacheRoot)) {
        New-Item -ItemType Directory -Path $CacheRoot | Out-Null
    }
    $lockPath = Join-Path $CacheRoot '.setup.lock'
    $timeout = Get-SetupLockTimeoutSec
    $logEvery = Get-SetupLockLogSec
    $started = Get-Date
    $lastLog = $started
    $loggedWait = $false
    while ($true) {
        try {
            return [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        } catch {
            if (-not (Test-IsSharingViolation $_)) { throw }
            $elapsed = [int]((Get-Date) - $started).TotalSeconds
            if ($elapsed -ge $timeout) {
                throw ("runner-env: timed out after {0}s waiting for setup lock" -f $timeout)
            }
            if (-not $loggedWait) {
                [Console]::Out.WriteLine('runner-env: waiting for setup lock')
                $loggedWait = $true
                $lastLog = Get-Date
            } elseif (((Get-Date) - $lastLog).TotalSeconds -ge $logEvery) {
                [Console]::Out.WriteLine(("runner-env: still waiting for setup lock ({0}s)" -f $elapsed))
                $lastLog = Get-Date
            }
            Start-Sleep -Milliseconds 200
        }
    }
}

function Stop-CacheCleanupChildren {
    Get-Job -ErrorAction SilentlyContinue | ForEach-Object {
        Stop-Job -Job $_ -ErrorAction SilentlyContinue
        Remove-Job -Job $_ -Force -ErrorAction SilentlyContinue
    }
}

function Get-ProcessStartId {
    param([int]$ProcessId)
    try {
        $statPath = "/proc/{0}/stat" -f $ProcessId
        if ((Test-CacheUnix) -and (Test-Path -LiteralPath $statPath)) {
            # .NET start times jitter between processes on Linux; use /proc.
            $stat = [IO.File]::ReadAllText($statPath)
            $fields = $stat.Substring($stat.LastIndexOf(')') + 2).Split(' ')
            return [string]$fields[19]
        }
        $proc = Get-Process -Id $ProcessId -ErrorAction Stop
        return $proc.StartTime.ToUniversalTime().Ticks.ToString()
    } catch {
        return ''
    }
}

function Read-ClaimFile {
    param([string]$Path)
    try {
        if (-not [IO.File]::Exists($Path)) { return '' }
        return ([IO.File]::ReadAllText($Path)).Trim()
    } catch {
        return ''
    }
}

function Write-ClaimFile {
    param([string]$Path, [string]$Value)
    [IO.File]::WriteAllText($Path, $Value)
}

function Get-CacheBootId {
    # Windows start times are absolute, so only /proc ticks need a boot id.
    if (Test-CacheUnix) { return (Read-ClaimFile '/proc/sys/kernel/random/boot_id') }
    return ''
}

function Test-ClaimSameBoot {
    param([string]$Claim)
    $recorded = Read-ClaimFile (Join-Path $Claim 'boot')
    if (-not $recorded) { return $true }
    $current = Get-CacheBootId
    return ((-not $current) -or ($recorded -eq $current))
}

function New-ClaimToken {
    return [Guid]::NewGuid().ToString('N')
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

function Test-RunnerWorkerProcess {
    param([int]$ProcessId)
    if (Test-Path -LiteralPath '/proc') {
        $cmdPath = "/proc/{0}/cmdline" -f $ProcessId
        if (-not (Test-Path -LiteralPath $cmdPath)) { return $false }
        $cmd = [IO.File]::ReadAllText($cmdPath).Replace([char]0, ' ')
        return [bool]($cmd -match 'Runner\.Worker|runner\.worker')
    }
    try {
        $proc = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId={0}" -f $ProcessId) -ErrorAction Stop
        return [bool]($proc -and ([string]$proc.Name -match 'Runner\.Worker'))
    } catch {
        return $false
    }
}

function Find-RunnerWorkerAncestor {
    $currentId = $PID
    $seen = @{}
    if (Test-Path -LiteralPath '/proc') {
        while ($currentId -gt 1 -and -not $seen.ContainsKey($currentId)) {
            $seen[$currentId] = $true
            if (Test-RunnerWorkerProcess -ProcessId $currentId) { return [int]$currentId }
            $parent = Get-UnixParentPid -ProcessId $currentId
            if ($parent -le 1) { break }
            $currentId = $parent
        }
        return 0
    }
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
    return 0
}

function Find-RunnerWorkerForRun {
    param([string]$RunId)
    if ([string]::IsNullOrWhiteSpace($RunId)) { return 0 }
    if (Test-Path -LiteralPath '/proc') {
        foreach ($dir in Get-ChildItem -LiteralPath '/proc' -Directory -ErrorAction SilentlyContinue) {
            $pidValue = 0
            if (-not [int]::TryParse($dir.Name, [ref]$pidValue)) { continue }
            if (-not (Test-RunnerWorkerProcess -ProcessId $pidValue)) { continue }
            $envPath = Join-Path $dir.FullName 'environ'
            if (-not (Test-Path -LiteralPath $envPath)) { continue }
            $text = [IO.File]::ReadAllText($envPath).Replace([char]0, "`n")
            if ($text -split "`n" -contains ("GITHUB_RUN_ID={0}" -f $RunId)) {
                return $pidValue
            }
        }
        return 0
    }
    return 0
}

function Get-LegacyRunWorkerState {
    param([string]$RunId)
    # 0 = matching Worker live, 1 = scan completed and none matched, 2 = cannot prove gone
    if ([string]::IsNullOrWhiteSpace($RunId) -or $RunId -notmatch '^[0-9]+$') { return 2 }
    if (Test-Path -LiteralPath '/proc') {
        $sawWorker = $false
        $inspected = $false
        foreach ($dir in Get-ChildItem -LiteralPath '/proc' -Directory -ErrorAction SilentlyContinue) {
            $pidValue = 0
            if (-not [int]::TryParse($dir.Name, [ref]$pidValue)) { continue }
            if (-not (Test-RunnerWorkerProcess -ProcessId $pidValue)) { continue }
            $sawWorker = $true
            $envPath = Join-Path $dir.FullName 'environ'
            if (-not (Test-Path -LiteralPath $envPath)) { continue }
            $inspected = $true
            $text = [IO.File]::ReadAllText($envPath).Replace([char]0, "`n")
            if ($text -split "`n" -contains ("GITHUB_RUN_ID={0}" -f $RunId)) { return 0 }
        }
        if ($sawWorker -and -not $inspected) { return 2 }
        return 1
    }
    try {
        $workers = @(Get-CimInstance -ClassName Win32_Process -Filter "Name='Runner.Worker.exe'" -ErrorAction Stop)
        if ($workers.Count -gt 0) { return 2 }
        return 1
    } catch {
        return 2
    }
}

function Start-ClaimHolder {
    param([string]$Claim)
    $escaped = $Claim.Replace("'", "''")
    $command = "`$deadline = (Get-Date).AddDays(1); while ((Test-Path -LiteralPath '$escaped') -and ((Get-Date) -lt `$deadline)) { Start-Sleep -Milliseconds 200 }"
    $exe = 'pwsh'
    try {
        $null = Get-Command pwsh -ErrorAction Stop
    } catch {
        $exe = 'powershell.exe'
    }
    $started = Start-Process -FilePath $exe -ArgumentList @('-NoProfile', '-Command', $command) -PassThru
    Set-Content -LiteralPath (Join-Path $Claim 'holder') -Value ([string]$started.Id) -Encoding ascii
    Write-ClaimFile (Join-Path $Claim 'holder-start') (Get-ProcessStartId -ProcessId $started.Id)
    return [int]$started.Id
}

function Get-ClaimOwnerPid {
    param([string]$Claim = '')
    $ancestor = Find-RunnerWorkerAncestor
    if ($ancestor -gt 0) { return [int]$ancestor }
    if (-not [string]::IsNullOrWhiteSpace($env:GITHUB_RUN_ID)) {
        $matched = Find-RunnerWorkerForRun -RunId $env:GITHUB_RUN_ID
        if ($matched -gt 0) { return [int]$matched }
    }
    if (-not [string]::IsNullOrWhiteSpace($Claim) -and (Test-Path -LiteralPath $Claim)) {
        return (Start-ClaimHolder -Claim $Claim)
    }
    return $PID
}

function Get-ClaimOwnerLine {
    param([string]$Claim = '')
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $ownerPid = Get-ClaimOwnerPid -Claim $Claim
    $start = Get-ProcessStartId -ProcessId $ownerPid
    if ([string]::IsNullOrWhiteSpace($start)) { $start = '0' }
    $run = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }
    $job = if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }
    $boot = Get-CacheBootId
    if ($boot -and -not [string]::IsNullOrWhiteSpace($Claim) -and (Test-Path -LiteralPath $Claim)) {
        Write-ClaimFile (Join-Path $Claim 'boot') $boot
    }
    return ("{0} {1} {2} {3} {4}" -f $run, $job, $now, $ownerPid, $start)
}

function Write-Claim {
    param([string]$Claim, [string]$Token = '')
    if (-not $Token) { $Token = New-ClaimToken }
    Write-ClaimFile (Join-Path $Claim 'token') $Token
    Set-Content -LiteralPath (Join-Path $Claim 'owner') -Value (Get-ClaimOwnerLine -Claim $Claim) -Encoding ascii
}

function Test-OwnerLive {
    param([string]$OwnerFile)
    if (-not (Test-Path -LiteralPath $OwnerFile)) { return $false }
    $claimDir = Split-Path -Parent $OwnerFile
    if (-not (Test-ClaimSameBoot -Claim $claimDir)) { return $false }
    $token = Read-ClaimFile (Join-Path $claimDir 'token')
    if ($token -and [IO.File]::Exists((Join-Path $claimDir ("released-{0}" -f $token)))) { return $false }
    $text = Read-ClaimFile $OwnerFile
    if (-not $text) { return $false }
    $parts = $text.Split(' ')
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    if ($parts.Length -ge 4) {
        $ownerPid = 0
        [void][int]::TryParse($parts[3], [ref]$ownerPid)
        if ($ownerPid -gt 0) {
            try {
                $null = Get-Process -Id $ownerPid -ErrorAction Stop
                $start = Get-ProcessStartId -ProcessId $ownerPid
                if ($parts.Length -ge 5 -and $parts[4] -ne '0' -and $start) {
                    return ($start -eq $parts[4])
                }
                # Without a start time the pid may be reused, so bound the claim's age.
                $claimedAt = [int64]0
                if ([int64]::TryParse($parts[2], [ref]$claimedAt) -and ($now - $claimedAt) -gt 86400) { return $false }
                return $true
            } catch {
                return $false
            }
        }
    }
    $runId = if ($parts.Length -ge 1) { [string]$parts[0] } else { '' }
    $workerState = Get-LegacyRunWorkerState -RunId $runId
    if ($workerState -eq 0) { return $true }
    if ($workerState -eq 1) { return $false }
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
    Set-Content -LiteralPath (Join-Path $Scratch 'owner') -Value (Get-ClaimOwnerLine -Claim $Scratch) -Encoding ascii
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

# Days after which unused Cargo output counts as stale.
function Get-CachePruneDays {
    $raw = [string]$env:CI_CACHE_PRUNE_DAYS
    if ($raw -match '^[1-9][0-9]{0,4}$') { return [int]$raw }
    return 14
}

function Remove-AbandonedOverflow {
    param([string]$CacheRoot)
    Get-ChildItem -LiteralPath $CacheRoot -Directory -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -like 'target-overflow-*'
    } | ForEach-Object {
        if (-not (Test-OverflowActive -CacheRoot $CacheRoot -DirName $_.Name)) {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

# Remove incremental output older than the cutoff. With -Units, also remove
# superseded build units, keeping the newest unit of each crate. Only call
# this for a target directory no other job is using.
function Remove-StaleTargetOutput {
    param([string]$Target, [switch]$Units)
    if (-not (Test-Path -LiteralPath $Target)) { return }
    $cutoff = [DateTime]::UtcNow.AddDays(-(Get-CachePruneDays))
    $profiles = New-Object System.Collections.Generic.List[string]
    foreach ($first in @(Get-ChildItem -LiteralPath $Target -Directory -Force -ErrorAction SilentlyContinue)) {
        $profiles.Add($first.FullName)
        foreach ($second in @(Get-ChildItem -LiteralPath $first.FullName -Directory -Force -ErrorAction SilentlyContinue)) {
            $profiles.Add($second.FullName)
        }
    }
    foreach ($profileDir in $profiles) {
        $fingerprints = Join-Path $profileDir '.fingerprint'
        if (-not (Test-Path -LiteralPath $fingerprints)) { continue }
        $incremental = Join-Path $profileDir 'incremental'
        if (Test-Path -LiteralPath $incremental) {
            foreach ($item in @(Get-ChildItem -LiteralPath $incremental -Force -ErrorAction SilentlyContinue)) {
                if ($item.LastWriteTimeUtc -lt $cutoff) {
                    Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
            }
        }
        if (-not $Units) { continue }
        $seen = @{}
        $deps = Join-Path $profileDir 'deps'
        $build = Join-Path $profileDir 'build'
        $entries = @(Get-ChildItem -LiteralPath $fingerprints -Directory -Force -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending)
        foreach ($entry in $entries) {
            if ($entry.Name -notmatch '^(.+)-([0-9a-f]{16})$') { continue }
            $crate = $Matches[1]
            $hash = $Matches[2]
            if (-not $seen.ContainsKey($crate)) { $seen[$crate] = $true; continue }
            if ($entry.LastWriteTimeUtc -ge $cutoff) { continue }
            Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
            $buildDir = Join-Path $build $entry.Name
            if (Test-Path -LiteralPath $buildDir) {
                Remove-Item -LiteralPath $buildDir -Recurse -Force -ErrorAction SilentlyContinue
            }
            if (Test-Path -LiteralPath $deps) {
                Get-ChildItem -LiteralPath $deps -Force -Filter ("*-{0}*" -f $hash) -ErrorAction SilentlyContinue | ForEach-Object {
                    Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }
}

# At most one age-based prune per target directory per day.
function Remove-StaleTargetOutputDaily {
    param([string]$Target)
    if (-not (Test-Path -LiteralPath $Target)) { return }
    $stamp = Join-Path $Target '.ci-pruned'
    if ([IO.File]::Exists($stamp) -and [IO.File]::GetLastWriteTimeUtc($stamp) -gt [DateTime]::UtcNow.AddDays(-1)) { return }
    Remove-StaleTargetOutput -Target $Target
    try { [IO.File]::WriteAllText($stamp, '') } catch { }
}

function Get-SlotTargetDir {
    param([string]$CacheRoot, [string]$Slot)
    if ($Slot -eq '0') { return (Join-Path $CacheRoot 'target') }
    return (Join-Path $CacheRoot ("target-slot-{0}" -f $Slot))
}

function Remove-StaleBeforeOverflow {
    param([string]$CacheRoot)
    Remove-AbandonedOverflow -CacheRoot $CacheRoot
    Remove-AbandonedScratch -CacheRoot $CacheRoot
    Remove-StaleClaims -CacheRoot $CacheRoot
    foreach ($i in 0, 1, 2, 3) {
        if (-not (Test-SlotClaimed -CacheRoot $CacheRoot -Slot ([string]$i))) {
            Remove-StaleTargetOutput -Target (Get-SlotTargetDir -CacheRoot $CacheRoot -Slot ([string]$i)) -Units
        }
    }
    [Console]::Error.WriteLine('local-cache: all target slots are in use; pruned stale output before overflow')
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
            Write-Claim -Claim $claim
            return [string]$i
        } catch {
            if ((Test-Path -LiteralPath $claim) -and -not (Test-OwnerLive -OwnerFile (Join-Path $claim 'owner'))) {
                Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction SilentlyContinue
                try {
                    New-Item -ItemType Directory -Path $claim -ErrorAction Stop | Out-Null
                    Write-Claim -Claim $claim
                    return [string]$i
                } catch {
                }
            }
        }
    }
    # Every slot is taken. Reclaim what can be reclaimed before going cold.
    Remove-StaleBeforeOverflow -CacheRoot $CacheRoot
    foreach ($i in 0, 1, 2, 3) {
        $claim = Join-Path $claims ("slot-{0}" -f $i)
        if (Test-Path -LiteralPath $claim) { continue }
        try {
            New-Item -ItemType Directory -Path $claim -ErrorAction Stop | Out-Null
        } catch {
            continue
        }
        Write-Claim -Claim $claim
        return [string]$i
    }
    $run = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { 'local' }
    $job = if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { 'job' }
    $token = New-ClaimToken
    $overflow = "overflow-{0}-{1}-{2}" -f $run, $job, $token.Substring(0, 12)
    $overflowClaim = Join-Path $claims $overflow
    if (-not (Test-Path -LiteralPath $overflowClaim)) {
        New-Item -ItemType Directory -Path $overflowClaim | Out-Null
    }
    Write-Claim -Claim $overflowClaim -Token $token
    return $overflow
}

function Get-ClaimDir {
    param([string]$CacheRoot, [string]$Slot)
    if ($Slot -match '^[0-3]$') { return (Join-Path $CacheRoot ("target-claims/slot-{0}" -f $Slot)) }
    if ($Slot -like 'overflow-*' -and $Slot -notmatch '[/\\]|\.\.') { return (Join-Path $CacheRoot ("target-claims/{0}" -f $Slot)) }
    return ''
}

function Get-ClaimToken {
    param([string]$CacheRoot, [string]$Slot)
    $claim = Get-ClaimDir -CacheRoot $CacheRoot -Slot $Slot
    if (-not $claim) { return '' }
    return (Read-ClaimFile (Join-Path $claim 'token'))
}

function Get-ClaimOwnerField {
    param([string]$Claim, [int]$Index)
    $parts = (Read-ClaimFile (Join-Path $Claim 'owner')).Split(' ')
    if ($parts.Length -gt $Index) { return [string]$parts[$Index] }
    return ''
}

# Stop the holder only when pid and start time both match, so a reused pid is
# never killed. An unverified holder exits by itself once the claim is gone.
function Stop-ClaimHolder {
    param([string]$Claim)
    $ownerPid = 0
    $text = Read-ClaimFile (Join-Path $Claim 'holder')
    if (-not [int]::TryParse($text, [ref]$ownerPid) -or $ownerPid -le 1) { return }
    if (-not (Test-ClaimSameBoot -Claim $Claim)) { return }
    $start = Read-ClaimFile (Join-Path $Claim 'holder-start')
    if (-not $start -and (Get-ClaimOwnerField -Claim $Claim -Index 3) -eq $text) {
        $start = Get-ClaimOwnerField -Claim $Claim -Index 4
    }
    if (-not $start -or $start -eq '0') { return }
    try {
        $proc = Get-Process -Id $ownerPid -ErrorAction Stop
        if ((Get-ProcessStartId -ProcessId $ownerPid) -ne $start) { return }
        Stop-Process -InputObject $proc -Force -ErrorAction SilentlyContinue
    } catch {
    }
}

# True when the caller owns the claim. Claims from v0.5 carry a token. Older
# claims have none and are checked against the caller's Runner.Worker.
function Test-CallerOwnsClaim {
    param([string]$Claim, [string]$Token = '')
    $recorded = Read-ClaimFile (Join-Path $Claim 'token')
    if ($Token) { return ($Token -ceq $recorded) }
    $ownerPid = 0
    [void][int]::TryParse((Get-ClaimOwnerField -Claim $Claim -Index 3), [ref]$ownerPid)
    $worker = [int](Find-RunnerWorkerAncestor)
    if ($recorded) { return ($worker -gt 0 -and $worker -eq $ownerPid) }
    if ($worker -gt 0 -and $ownerPid -gt 0 -and $worker -ne $ownerPid -and (Test-RunnerWorkerProcess -ProcessId $ownerPid)) {
        return $false
    }
    return $true
}

function Release-TargetSlot {
    param([string]$CacheRoot, [string]$Slot, [string]$Token = '')
    if ([string]::IsNullOrWhiteSpace($CacheRoot) -or [string]::IsNullOrWhiteSpace($Slot)) { return }
    $claim = Get-ClaimDir -CacheRoot $CacheRoot -Slot $Slot
    if (-not $claim) { return }
    if (Test-Path -LiteralPath $claim) {
        if (-not (Test-CallerOwnsClaim -Claim $claim -Token $Token)) {
            Write-Output ("local-cache: slot={0} is owned by another claim; not released" -f $Slot)
            return
        }
        Stop-ClaimHolder -Claim $claim
        if ($Slot -match '^[0-3]$' -and $env:CI_CACHE_SKIP_MAINTENANCE -ne 'true') {
            Remove-StaleTargetOutputDaily -Target (Get-SlotTargetDir -CacheRoot $CacheRoot -Slot $Slot)
        }
    }
    if ($Slot -like 'overflow-*') {
        $dir = Join-Path $CacheRoot ("target-{0}" -f $Slot)
        if (Test-Path -LiteralPath $dir) {
            Remove-Item -LiteralPath $dir -Recurse -Force
        }
    }
    if (Test-Path -LiteralPath $claim) {
        Remove-Item -LiteralPath $claim -Recurse -Force
    }
}

# Without the setup lock, a tokened claim is only marked released. The marker
# names this claim's token, so it cannot affect a later owner.
function Release-TargetSlotUnlocked {
    param([string]$CacheRoot, [string]$Slot, [string]$Token = '')
    if ([string]::IsNullOrWhiteSpace($CacheRoot) -or [string]::IsNullOrWhiteSpace($Slot)) { return }
    $claim = Get-ClaimDir -CacheRoot $CacheRoot -Slot $Slot
    if (-not $claim -or -not (Test-Path -LiteralPath $claim)) { return }
    $recorded = Read-ClaimFile (Join-Path $claim 'token')
    if (-not $recorded) {
        Release-TargetSlot -CacheRoot $CacheRoot -Slot $Slot -Token $Token
        return
    }
    if (-not (Test-CallerOwnsClaim -Claim $claim -Token $Token)) { return }
    Write-ClaimFile (Join-Path $claim ("released-{0}" -f $recorded)) ''
    Stop-ClaimHolder -Claim $claim
}

# Drop whole extracted crates, oldest first. Removing single files would leave
# crates that Cargo still believes are complete.
function Limit-CrateCache {
    param([string]$Dir, [int64]$Budget)
    if (-not (Test-Path -LiteralPath $Dir)) { return }
    $size = [int64](Get-CacheBytes $Dir)
    if ($size -le $Budget) { return }
    $crates = @(Get-ChildItem -LiteralPath $Dir -Directory -ErrorAction SilentlyContinue | ForEach-Object {
        Get-ChildItem -LiteralPath $_.FullName -Directory -ErrorAction SilentlyContinue
    } | Sort-Object LastWriteTimeUtc)
    foreach ($crate in $crates) {
        if ($size -le $Budget) { break }
        $bytes = [int64](Get-CacheBytes $crate.FullName)
        Remove-Item -LiteralPath $crate.FullName -Recurse -Force -ErrorAction SilentlyContinue
        $size -= $bytes
    }
}

# Recorded by maintenance as "<bytes> <budget> <epoch> <id>".
function Write-CacheSize {
    param([string]$CacheRoot, [int64]$Size, [int64]$Budget)
    $id = if ($env:CI_CACHE_MAINT_ID) { [string]$env:CI_CACHE_MAINT_ID } else { 'none' }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    try {
        [IO.File]::WriteAllText((Join-Path $CacheRoot '.cache-size'), ("{0} {1} {2} {3}" -f $Size, $Budget, $now, $id))
    } catch { }
}

function Read-CacheSize {
    param([string]$CacheRoot)
    $text = Read-ClaimFile (Join-Path $CacheRoot '.cache-size')
    if ($text -notmatch '^([0-9]{1,18}) ([0-9]{1,18}) ([0-9]{1,18}) ?(\S*)$') { return $null }
    return @{ Size = [int64]$Matches[1]; Budget = [int64]$Matches[2]; At = [int64]$Matches[3]; Id = [string]$Matches[4] }
}

# Setup-time maintenance. Uses the size recorded at the last release and
# never walks a cache that was within budget.
function Initialize-LocalCache {
    param([string]$CacheRoot, [int]$MaxGb = 30)
    $maxBytes = [int64]$MaxGb * 1GB
    Remove-StaleClaims -CacheRoot $CacheRoot
    Remove-AbandonedScratch -CacheRoot $CacheRoot
    $recorded = Read-CacheSize -CacheRoot $CacheRoot
    if ($null -eq $recorded) {
        Write-Output ("local-cache: size=unrecorded budget={0} cleanup=deferred" -f $maxBytes)
        return
    }
    if ($recorded.Size -gt $maxBytes -and $maxBytes -lt $recorded.Budget) {
        # The bound shrank since the last pass, so trim before a slot is claimed.
        Maintain-LocalCache -CacheRoot $CacheRoot -MaxGb $MaxGb
        return
    }
    Write-Output ("local-cache: size={0} budget={1} cleanup=deferred source=recorded" -f $recorded.Size, $maxBytes)
}

# True when this release can skip measuring.
function Test-ReleaseCanSkip {
    param([string]$CacheRoot, [int]$MaxGb, [string]$Slot)
    $recorded = Read-CacheSize -CacheRoot $CacheRoot
    if ($null -eq $recorded) { return $false }
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $recorded.At
    if ($age -lt 0) { return $false }
    if ($env:CI_CACHE_MAINT_ID -and $recorded.Id -ceq [string]$env:CI_CACHE_MAINT_ID) { return $true }
    # Jobs without a Cargo slot grow the cache slowly, so an hourly check is enough.
    return ([string]::IsNullOrWhiteSpace($Slot) -and $age -lt 3600 -and $recorded.Size -le ([int64]$MaxGb * 1GB))
}

function Maintain-LocalCache {
    param([string]$CacheRoot, [int]$MaxGb = 30)
    if (-not (Test-Path -LiteralPath $CacheRoot)) { return }
    Remove-StaleClaims -CacheRoot $CacheRoot
    Remove-AbandonedScratch -CacheRoot $CacheRoot
    $maxBytes = [int64]$MaxGb * 1GB
    $size = Get-CacheBytes $CacheRoot
    if ($size -le $maxBytes) {
        Write-CacheSize -CacheRoot $CacheRoot -Size $size -Budget $maxBytes
        Write-Output ("local-cache: size={0} budget={1} cleanup=skipped" -f $size, $maxBytes)
        return
    }
    Write-Output ("local-cache: size={0} budget={1} cleanup=start" -f $size, $maxBytes)
    Remove-AbandonedOverflow -CacheRoot $CacheRoot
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
        Remove-StaleTargetOutput -Target $target -Units
    }
    # Virtualenvs no job has asked for in two weeks.
    $idle = [DateTime]::UtcNow.AddDays(-14)
    foreach ($venv in @(Get-ChildItem -LiteralPath $CacheRoot -Directory -Filter 'venv-*' -ErrorAction SilentlyContinue)) {
        if ($venv.Name -notlike 'venv-*' -or $venv.LastWriteTimeUtc -ge $idle) { continue }
        if ($env:UV_PROJECT_ENVIRONMENT -and ([IO.Path]::GetFullPath($env:UV_PROJECT_ENVIRONMENT) -eq $venv.FullName)) { continue }
        Remove-Item -LiteralPath $venv.FullName -Recurse -Force -ErrorAction SilentlyContinue
    }
    $records = @(Get-CacheFileRecords -Root $CacheRoot)
    $size = Measure-CacheRecords -Records $records
    if ($size -gt $maxBytes) {
        $remaining = [int64]$size
        $inodeLeft = @{}
        $inodeBytes = @{}
        foreach ($record in $records) {
            if ($inodeLeft.ContainsKey($record.Id)) {
                $inodeLeft[$record.Id] = [int]$inodeLeft[$record.Id] + 1
            } else {
                $inodeLeft[$record.Id] = 1
                $inodeBytes[$record.Id] = [int64]$record.Length
            }
        }
        $prefixes = @(
            ((Join-Path $CacheRoot 'uv-cache') + [IO.Path]::DirectorySeparatorChar),
            ((Join-Path $CacheRoot 'pip') + [IO.Path]::DirectorySeparatorChar)
        )
        $candidates = New-Object System.Collections.Generic.List[object]
        foreach ($record in $records) {
            foreach ($prefix in $prefixes) {
                if ($record.Path.StartsWith($prefix, [System.StringComparison]::Ordinal)) {
                    $candidates.Add($record) | Out-Null
                    break
                }
            }
        }
        $candidates | Sort-Object Mtime | ForEach-Object {
            if ($remaining -le $maxBytes) { return }
            Remove-Item -LiteralPath $_.Path -Force -ErrorAction SilentlyContinue
            if ($inodeLeft.ContainsKey($_.Id) -and [int]$inodeLeft[$_.Id] -gt 0) {
                $inodeLeft[$_.Id] = [int]$inodeLeft[$_.Id] - 1
                if ([int]$inodeLeft[$_.Id] -le 0) {
                    $remaining -= [int64]$inodeBytes[$_.Id]
                }
            }
        }
    }
    if ($size -gt $maxBytes) {
        Limit-CrateCache -Dir (Join-Path $CacheRoot (Join-Path 'cargo' (Join-Path 'registry' 'src'))) -Budget ([int64][Math]::Floor($maxBytes / 6))
        $size = Get-CacheBytes $CacheRoot
    }
    if ($size -gt $maxBytes -and (Test-Path -LiteralPath $target) -and -not $slot0Claimed) {
        Get-ChildItem -LiteralPath $target -Force -ErrorAction SilentlyContinue | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
        $size = Get-CacheBytes $CacheRoot
    }
    Write-CacheSize -CacheRoot $CacheRoot -Size $size -Budget $maxBytes
    Write-Output ("local-cache: size={0} budget={1} cleanup=done" -f $size, $maxBytes)
}
