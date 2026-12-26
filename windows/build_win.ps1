param(
    [string]$Version = "1.6.0"
)

$ErrorActionPreference = "Stop"
$Version = $Version.TrimStart('v', 'V')

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Dist = Join-Path $Root "dist"
$StageRoot = Join-Path $Dist "win-stage"
$AppStage = Join-Path $StageRoot "DocCompare"
$WebStage = Join-Path $AppStage "web"

if (Test-Path $StageRoot) {
    Remove-Item -Recurse -Force $StageRoot
}
New-Item -ItemType Directory -Force -Path $Dist | Out-Null
New-Item -ItemType Directory -Force -Path $AppStage | Out-Null
New-Item -ItemType Directory -Force -Path $WebStage | Out-Null

Write-Host "=== [1/4] Compiling self-contained Windows x64 DocCompare.exe (v$Version) ==="
$CsprojPath = Join-Path $Root "windows\DocCompareWin.csproj"
dotnet publish $CsprojPath `
    -c Release `
    -r win-x64 `
    --self-contained true `
    -p:Version=$Version `
    -p:AssemblyVersion="$Version.0" `
    -p:FileVersion="$Version.0" `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true `
    -p:DebugType=none `
    -p:DebugSymbols=false `
    -o $AppStage

if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish failed with exit code $LASTEXITCODE"
}

Write-Host "=== [2/4] Bundling offline Web UI resources ==="
Copy-Item (Join-Path $Root "index.html") -Destination (Join-Path $WebStage "index.html") -Force
Copy-Item (Join-Path $Root "css") -Destination (Join-Path $WebStage "css") -Recurse -Force
Copy-Item (Join-Path $Root "js") -Destination (Join-Path $WebStage "js") -Recurse -Force
Copy-Item (Join-Path $Root "README.md") -Destination (Join-Path $AppStage "README.md") -Force
Copy-Item (Join-Path $Root "LICENSE") -Destination (Join-Path $AppStage "LICENSE") -Force

$BuiltExe = Join-Path $AppStage "DocCompare.exe"
$BuiltIndex = Join-Path $WebStage "index.html"
if (-not (Test-Path $BuiltExe)) { throw "Expected $BuiltExe was not produced!" }
if (-not (Test-Path $BuiltIndex)) { throw "Expected $BuiltIndex was not bundled!" }

Write-Host "=== [3/4] Packaging Portable Windows x64 ZIP ==="
$PortableZip = Join-Path $Dist "DocCompare-$Version-Windows-x64.zip"
if (Test-Path $PortableZip) {
    Remove-Item -Force $PortableZip
}
Compress-Archive -Path $AppStage -DestinationPath $PortableZip -CompressionLevel Optimal -Force

Write-Host "=== [4/4] Packaging Windows Installer (Setup.exe via Inno Setup 6) ==="
$IsccCandidates = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "${env:ProgramFiles}\Inno Setup 6\ISCC.exe"
)
$Iscc = $IsccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Iscc) {
    $Cmd = Get-Command iscc -ErrorAction SilentlyContinue
    if ($Cmd) { $Iscc = $Cmd.Source }
}
if (-not $Iscc) {
    Write-Host "Inno Setup 6 not found in default paths; installing via Chocolatey..."
    choco install innosetup -y --no-progress
    $Iscc = $IsccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $Iscc) {
    throw "Could not locate Inno Setup 6 (ISCC.exe)."
}

$IssPath = Join-Path $Root "windows\installer.iss"
& $Iscc "/DMyAppVersion=$Version" $IssPath
if ($LASTEXITCODE -ne 0) {
    throw "Inno Setup compilation failed with exit code $LASTEXITCODE"
}

$SetupExe = Join-Path $Dist "DocCompare-$Version-Windows-x64-Setup.exe"
if (-not (Test-Path $SetupExe)) {
    throw "Expected installer $SetupExe was not produced!"
}

Remove-Item -Recurse -Force $StageRoot

Write-Host "=== Windows Release Packages Ready in $Dist ==="
Get-ChildItem $Dist -File | Select-Object Name, Length
