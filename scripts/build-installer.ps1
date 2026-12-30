$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot  = Split-Path -Parent $scriptDir

& powershell -ExecutionPolicy Bypass -File (Join-Path $scriptDir 'ensure-deps.ps1')
if ($LASTEXITCODE -ne 0) { throw "Dependency setup failed" }

. (Join-Path $scriptDir 'compile-common.ps1')

$appName = Get-AppName
$semVer  = (Get-Content (Join-Path $repoRoot 'VERSION') -Raw).Trim()
$verCs   = Join-Path $repoRoot 'vendor\AppVersion.g.cs'
$wvDir   = Join-Path $repoRoot 'vendor\webview2'
$icoPath = Join-Path $repoRoot 'vendor\memo.ico'
$csc     = Get-CscPath

$distDir  = Join-Path $repoRoot 'dist'
$stageDir = Join-Path $distDir '_stage'
$stageApp = Join-Path $stageDir 'app'

if (Test-Path $stageDir) { Remove-Item $stageDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $stageApp | Out-Null

# 1. Stage WebView2 runtime libraries & whitelisted WebUI
Copy-Item (Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll') -Destination $stageApp -Force
Copy-Item (Join-Path $wvDir 'Microsoft.Web.WebView2.WinForms.dll') -Destination $stageApp -Force
Copy-Item (Join-Path $wvDir 'WebView2Loader.dll') -Destination $stageApp -Force
Copy-WebUI $repoRoot (Join-Path $stageApp 'ui')

# 2. Compile main app executable
$stageMainExe = Join-Path $stageDir ($appName + '.exe')
Invoke-CompileMainApp $repoRoot $stageMainExe

# 3. Compile Uninstall.exe
$uninstExe = Join-Path $stageDir 'Uninstall.exe'
$pathsCs = Join-Path $repoRoot 'src\App\StoragePaths.cs'
# Embed the exact staged files so even a custom install folder can be cleaned non-recursively.
$manifest = Join-Path $distDir '_program-files.txt'
$entries = Get-ChildItem -LiteralPath $stageDir -Recurse -File | Sort-Object FullName | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
    $hash + "`t" + $_.FullName.Substring($stageDir.Length + 1)
}
[IO.File]::WriteAllLines($manifest, [string[]]$entries, (New-Object System.Text.UTF8Encoding $false))
$uninstArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$icoPath",
    "/out:$uninstExe",
    "/resource:$manifest,program-files.txt",
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Core.dll',
    '/r:System.Web.Extensions.dll',
    $pathsCs,
    $verCs,
    (Join-Path $repoRoot 'src\Installer\Uninstall.cs')
)
try {
    & $csc @uninstArgs
    if ($LASTEXITCODE -ne 0) { throw "Uninstall.exe compile failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item -LiteralPath $manifest -Force -ErrorAction SilentlyContinue
}

# 4. Create Portable ZIP & embedded payload.zip (ASCII-safe release filenames for GitHub Releases)
# Overwrite only the requested version. Other releases in dist may be the user's only copy.
$portableZip = Join-Path $distDir ("Memo-Windows-Portable-v{0}.zip" -f $semVer)
$payloadZip  = Join-Path $distDir '_payload.zip'
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue
[System.IO.Compression.ZipFile]::CreateFromDirectory($stageDir, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
Copy-Item $payloadZip -Destination $portableZip -Force

# 5. Compile single-file Setup.exe installer
$setupExe = Join-Path $distDir ("Memo-Windows-Setup-v{0}.exe" -f $semVer)
$setupArgs = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$icoPath",
    "/out:$setupExe",
    "/resource:$payloadZip,payload.zip",
    '/r:System.Windows.Forms.dll',
    '/r:System.Drawing.dll',
    '/r:System.Core.dll',
    '/r:System.IO.Compression.dll',
    '/r:System.IO.Compression.FileSystem.dll',
    '/r:System.Web.Extensions.dll',
    $pathsCs,
    $verCs,
    (Join-Path $repoRoot 'src\Installer\Setup.cs')
)
& $csc @setupArgs
if ($LASTEXITCODE -ne 0) { throw "Setup.exe compile failed with exit code $LASTEXITCODE" }

# Cleanup staging files
Remove-Item $stageDir -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $payloadZip -Force -ErrorAction SilentlyContinue

$sizeKB = [Math]::Round((Get-Item $setupExe).Length / 1KB, 1)
Write-Host "[build-installer] Done!"
Write-Host "  Installer : $setupExe ($sizeKB KB)"
Write-Host "  Portable  : $portableZip"
