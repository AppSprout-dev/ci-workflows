# Run TEST_COMMAND and copy stdout/stderr to CI_RUNNER_OUTPUT_PATH for work-count.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$commandText = $env:TEST_COMMAND
if ([string]::IsNullOrWhiteSpace($commandText)) {
    throw 'capture-test-output: TEST_COMMAND is empty'
}

$out = $env:CI_RUNNER_OUTPUT_PATH
if ([string]::IsNullOrWhiteSpace($out)) {
    Invoke-Expression $commandText
    if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }
    exit 0
}

$dir = Split-Path -Parent $out
if (-not [string]::IsNullOrWhiteSpace($dir) -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir | Out-Null
}

$captured = & {
    Invoke-Expression $commandText
} *>&1
$status = 0
if ($null -ne $LASTEXITCODE) { $status = $LASTEXITCODE }
$lines = @()
foreach ($item in $captured) {
    $text = [string]$item
    $lines += $text
    Write-Output $text
}
$utf8 = New-Object System.Text.UTF8Encoding $false
[System.IO.File]::WriteAllLines($out, $lines, $utf8)
exit $status
