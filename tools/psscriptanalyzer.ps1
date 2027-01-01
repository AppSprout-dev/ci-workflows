Install-Module PSScriptAnalyzer -Force -Scope CurrentUser
$results = @()
foreach ($path in @(
        'actions/runner-env/setup.ps1',
        'actions/runner-env/local-cache.ps1',
        'actions/runner-env/release-cache.ps1',
        'tools/capture-test-output.ps1',
        'test/runner-env.ps1',
        'test/runner-env-windows-powershell.ps1',
        'test/runner-env-keep-dotnet.ps1',
        'test/runner-env-rustup-proxies.ps1',
        'test/runner-env-dotnet-guards.ps1',
        'tools/psscriptanalyzer.ps1'
    )) {
    $results += Invoke-ScriptAnalyzer -Path $path -Severity Error
}
if ($results) {
    $results | Format-Table -AutoSize
    exit 1
}
