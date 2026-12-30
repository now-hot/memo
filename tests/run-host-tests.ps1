$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $scriptDir

& powershell -ExecutionPolicy Bypass -File (Join-Path $repoRoot 'scripts\ensure-deps.ps1')
if ($LASTEXITCODE -ne 0) { throw "Dependency setup failed" }

. (Join-Path $repoRoot 'scripts\compile-common.ps1')

$csc = Get-CscPath
$wvDir = Join-Path $repoRoot 'vendor\webview2'
$wvCore = Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll'
$wvWin  = Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll'
$verCs  = Join-Path $repoRoot 'vendor\AppVersion.g.cs'

$outExe = Join-Path $env:TEMP ("memo_host_tests_" + [Guid]::NewGuid().ToString('N').Substring(0, 8) + ".exe")
try {
    $appSources = Get-ChildItem (Join-Path $repoRoot 'src\App') -Filter '*.cs' -File |
        Sort-Object Name |
        Select-Object -ExpandProperty FullName
    $cscArgs = @(
        '/nologo', '/target:exe', '/platform:x64', '/codepage:65001',
        '/main:MemoV2.HostSelfTests', '/define:HOST_TESTS',
        "/out:$outExe",
        "/r:$wvCore",
        "/r:$wvWin",
        '/r:System.Windows.Forms.dll',
        '/r:System.Drawing.dll',
        '/r:System.Core.dll',
        '/r:System.Net.dll',
        '/r:System.IO.Compression.dll',
        '/r:System.IO.Compression.FileSystem.dll',
        '/r:System.Web.Extensions.dll',
        $verCs,
        (Join-Path $repoRoot 'src\Installer\Uninstall.cs'),
        (Join-Path $repoRoot 'src\Installer\Setup.cs'),
        (Join-Path $scriptDir 'host-tests.cs')
    ) + $appSources

    & $csc @cscArgs
    if ($LASTEXITCODE -ne 0) { throw "Host test compilation failed" }

    $fixture = Join-Path $env:TEMP ("memo_junction_" + [Guid]::NewGuid().ToString('N'))
    $target = Join-Path $fixture 'target'
    $junction = Join-Path $fixture 'link'
    [IO.Directory]::CreateDirectory($target) | Out-Null
    try {
        New-Item -ItemType Junction -Path $junction -Target $target -ErrorAction Stop | Out-Null
        & $outExe $junction
        if ($LASTEXITCODE -ne 0) { throw "Host tests failed with exit code $LASTEXITCODE" }
    } finally {
        if ([IO.Directory]::Exists($junction)) { [IO.Directory]::Delete($junction) }
        [IO.Directory]::Delete($target)
        [IO.Directory]::Delete($fixture)
    }
} finally {
    if (Test-Path $outExe) { Remove-Item $outExe -Force -ErrorAction SilentlyContinue }
}
