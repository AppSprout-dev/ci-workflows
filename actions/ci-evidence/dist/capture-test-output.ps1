# Run TEST_COMMAND and copy stdout/stderr to CI_RUNNER_OUTPUT_PATH for work-count.
# A failing native command stops the run at that statement, matching errexit in
# the bash twin, unless the next statement inspects $LASTEXITCODE or $? itself.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$commandText = $env:TEST_COMMAND
if ([string]::IsNullOrWhiteSpace($commandText)) {
    throw 'capture-test-output: TEST_COMMAND is empty'
}

function Add-ExitCheck {
    param([string]$Text)
    $tokens = $null
    $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count -gt 0 -or $null -eq $ast.EndBlock) { return $Text }
    $statements = @($ast.EndBlock.Statements)
    $check = "`nif (`$global:LASTEXITCODE -ne 0) { exit `$global:LASTEXITCODE }`n"
    $builder = New-Object System.Text.StringBuilder
    $cursor = 0
    $handled = $false
    for ($i = 0; $i -lt $statements.Count; $i++) {
        $statement = $statements[$i]
        $insert = $check
        if ($handled) { $insert = "`n`$global:LASTEXITCODE = 0`n" }
        $handled = $false
        if ($statement -is [System.Management.Automation.Language.FunctionDefinitionAst]) { continue }
        if ($statement -is [System.Management.Automation.Language.TypeDefinitionAst]) { continue }
        if ($i + 1 -lt $statements.Count -and $statements[$i + 1].Extent.Text -match '(?i)\$\{?(global:)?(LASTEXITCODE|\?)') {
            $handled = $true
            continue
        }
        $end = $statement.Extent.EndOffset
        [void]$builder.Append($Text.Substring($cursor, $end - $cursor))
        [void]$builder.Append($insert)
        $cursor = $end
    }
    [void]$builder.Append($Text.Substring($cursor))
    return $builder.ToString()
}

$guarded = Add-ExitCheck -Text $commandText
$global:LASTEXITCODE = 0

$out = $env:CI_RUNNER_OUTPUT_PATH
if ([string]::IsNullOrWhiteSpace($out)) {
    Invoke-Expression $guarded
    exit $global:LASTEXITCODE
}

$out = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($out)
$dir = Split-Path -Parent $out
if (-not [string]::IsNullOrWhiteSpace($dir) -and -not (Test-Path -LiteralPath $dir)) {
    New-Item -ItemType Directory -Path $dir | Out-Null
}

$utf8 = New-Object System.Text.UTF8Encoding $false
$captureWriter = New-Object System.IO.StreamWriter($out, $false, $utf8)
$captureWriter.AutoFlush = $true
try {
    & {
        Invoke-Expression $guarded
    } *>&1 | ForEach-Object {
        $line = [string]$_
        $captureWriter.WriteLine($line)
        $line
    }
}
finally {
    $captureWriter.Dispose()
}
exit $global:LASTEXITCODE
