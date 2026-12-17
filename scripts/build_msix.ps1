<#
.SYNOPSIS
  Builds a Microsoft Store-ready Windows x64 MSIX package for Piku.

.DESCRIPTION
  1. Compiles release `piku.exe` via `pnpm tauri build --no-bundle` (unless -SkipCargoBuild is passed).
  2. Renders `packaging/msix/AppxManifest.template.xml` using Partner Center identity fields from
     CLI arguments or `packaging/msix/store-identity.local.json`.
  3. Indexes scaled & unplated Store visual assets via Windows SDK `makepri.exe`.
  4. Packs an unsigned `.msix` via `makeappx.exe` (upload the unsigned `.msix` directly to
     Microsoft Partner Center; Microsoft signs Store packages automatically for free).
  5. Optional `-SelfSign` creates a separate local dev-signed copy for sideload testing on this PC.

.EXAMPLE
  # Store submission build (reads packaging/msix/store-identity.local.json):
  .\scripts\build_msix.ps1

.EXAMPLE
  # Quick repackage using already-built target/release/piku.exe:
  .\scripts\build_msix.ps1 -SkipCargoBuild
#>
[CmdletBinding()]
param(
    [string]$IdentityName = "",
    [string]$Publisher = "",
    [string]$PublisherDisplayName = "",
    [string]$DisplayName = "",
    [string]$Version = "",
    [int]$CargoJobs = 1,
    [switch]$SkipCargoBuild,
    [switch]$SelfSign
)

$ErrorActionPreference = "Stop"

$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$MsixSourceDir = Join-Path $ProjectRoot "packaging\msix"
$LocalIdentityPath = Join-Path $MsixSourceDir "store-identity.local.json"
$TemplatePath = Join-Path $MsixSourceDir "AppxManifest.template.xml"
$AssetsDir = Join-Path $MsixSourceDir "Assets"
$PkgJson = Get-Content (Join-Path $ProjectRoot "package.json") -Raw | ConvertFrom-Json

# 1. Resolve identity (CLI args > store-identity.local.json > dev defaults)
$LocalIdentity = $null
if (Test-Path $LocalIdentityPath) {
    $LocalIdentity = Get-Content $LocalIdentityPath -Raw | ConvertFrom-Json
}

if (-not $IdentityName) {
    if ($LocalIdentity -and $LocalIdentity.identityName) { $IdentityName = $LocalIdentity.identityName }
    else { $IdentityName = "AashuPatel.Piku" }
}
if (-not $Publisher) {
    if ($LocalIdentity -and $LocalIdentity.publisher) { $Publisher = $LocalIdentity.publisher }
    else { $Publisher = "CN=PikuDev" }
}
if (-not $PublisherDisplayName) {
    if ($LocalIdentity -and $LocalIdentity.publisherDisplayName) { $PublisherDisplayName = $LocalIdentity.publisherDisplayName }
    else { $PublisherDisplayName = "Aashu Patel" }
}
if (-not $DisplayName) {
    if ($LocalIdentity -and $LocalIdentity.displayName) { $DisplayName = $LocalIdentity.displayName }
    else { $DisplayName = "Piku" }
}
if (-not $Version) {
    $BaseVer = [string]$PkgJson.version
    if ($BaseVer -match '^\d+\.\d+\.\d+$') {
        $Version = "$BaseVer.0"
    } elseif ($BaseVer -match '^\d+\.\d+\.\d+\.\d+$') {
        $Version = $BaseVer
    } else {
        throw "Unsupported package.json version format for MSIX: $BaseVer"
    }
}

# 2. Locate Windows SDK tools (makeappx.exe, makepri.exe, signtool.exe)
$KitsRoot = "C:\Program Files (x86)\Windows Kits\10\bin"
$MakeAppx = Get-ChildItem -Path $KitsRoot -Recurse -Filter "makeappx.exe" -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -like "*\x64\*" } |
    Sort-Object FullName |
    Select-Object -Last 1 -ExpandProperty FullName

if (-not $MakeAppx) {
    throw "Windows 10/11 SDK makeappx.exe (x64) not found under $KitsRoot. Install the Windows SDK."
}
$SdkBinDir = Split-Path $MakeAppx -Parent
$MakePri = Join-Path $SdkBinDir "makepri.exe"
$SignTool = Join-Path $SdkBinDir "signtool.exe"
if (-not (Test-Path $MakePri)) {
    throw "makepri.exe not found in $SdkBinDir"
}

Write-Host "==> Using Windows SDK tools: $SdkBinDir"
Write-Host "==> Identity: Name=$IdentityName | Publisher=$Publisher | Version=$Version"

# 3. Build release piku.exe if requested
$ExePath = Join-Path $ProjectRoot "src-tauri\target\release\piku.exe"
if (-not $SkipCargoBuild) {
    Write-Host "==> Building release piku.exe (CARGO_BUILD_JOBS=$CargoJobs)..."
    Push-Location $ProjectRoot
    try {
        $env:CARGO_BUILD_JOBS = "$CargoJobs"
        & pnpm tauri build --no-bundle
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm tauri build --no-bundle failed with exit code $LASTEXITCODE"
        }
    } finally {
        Pop-Location
    }
}
if (-not (Test-Path $ExePath)) {
    throw "Release binary not found at $ExePath. Run without -SkipCargoBuild first."
}

# 4. Stage MSIX package layout
$BundleOutDir = Join-Path $ProjectRoot "src-tauri\target\release\bundle\msix"
$StageDir = Join-Path $BundleOutDir "staging"
$PriWorkDir = Join-Path $BundleOutDir "pri-work"

if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
if (Test-Path $PriWorkDir) { Remove-Item -Recurse -Force $PriWorkDir }
New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "Assets") | Out-Null
New-Item -ItemType Directory -Force -Path $PriWorkDir | Out-Null

Copy-Item -Force $ExePath (Join-Path $StageDir "piku.exe")
Copy-Item -Force (Join-Path $AssetsDir "*.png") (Join-Path $StageDir "Assets\")

# Render AppxManifest.xml with XML-safe escaping
function Escape-Xml([string]$val) {
    return [System.Security.SecurityElement]::Escape($val)
}

$ManifestXml = Get-Content $TemplatePath -Raw -Encoding UTF8
$ManifestXml = $ManifestXml.Replace("{{IDENTITY_NAME}}", (Escape-Xml $IdentityName))
$ManifestXml = $ManifestXml.Replace("{{PUBLISHER}}", (Escape-Xml $Publisher))
$ManifestXml = $ManifestXml.Replace("{{VERSION}}", (Escape-Xml $Version))
$ManifestXml = $ManifestXml.Replace("{{DISPLAY_NAME}}", (Escape-Xml $DisplayName))
$ManifestXml = $ManifestXml.Replace("{{PUBLISHER_DISPLAY_NAME}}", (Escape-Xml $PublisherDisplayName))

$StagedManifest = Join-Path $StageDir "AppxManifest.xml"
[System.IO.File]::WriteAllText($StagedManifest, $ManifestXml, (New-Object System.Text.UTF8Encoding($false)))

# 5. Generate a single unified resources.pri (required for standalone single-MSIX Store uploads)
$PriConfig = Join-Path $PriWorkDir "priconfig.xml"
$PriOut = Join-Path $StageDir "resources.pri"
Write-Host "==> Generating unified resources.pri..."
& $MakePri createconfig /cf $PriConfig /dq en-US /o | Out-Null
if ($LASTEXITCODE -ne 0) { throw "makepri createconfig failed ($LASTEXITCODE)" }

# Remove <packaging> autoResourcePackage splits so makepri outputs one merged resources.pri
$PriXml = Get-Content $PriConfig -Raw -Encoding UTF8
$PriXml = [regex]::Replace($PriXml, '(?s)<packaging>.*?</packaging>', '')
[System.IO.File]::WriteAllText($PriConfig, $PriXml, (New-Object System.Text.UTF8Encoding($false)))

& $MakePri new /pr $StageDir /cf $PriConfig /mn $StagedManifest /of $PriOut /o | Out-Null
if ($LASTEXITCODE -ne 0) { throw "makepri new failed ($LASTEXITCODE)" }

# 6. Pack unsigned MSIX (Store-ready format)
$ShortVer = $PkgJson.version
$MsixPath = Join-Path $BundleOutDir "Piku_${ShortVer}_x64.msix"
Write-Host "==> Packing MSIX: $MsixPath"
& $MakeAppx pack /o /d $StageDir /p $MsixPath
if ($LASTEXITCODE -ne 0) { throw "makeappx pack failed ($LASTEXITCODE)" }

$Hash = (Get-FileHash $MsixPath -Algorithm SHA256).Hash
$SizeBytes = (Get-Item $MsixPath).Length
Write-Host ""
Write-Host "MSIX build succeeded!"
Write-Host "  Package : $MsixPath"
Write-Host "  Size    : $SizeBytes bytes ($([math]::Round($SizeBytes / 1MB, 2)) MiB)"
Write-Host "  SHA-256 : $Hash"

if ($Publisher -eq "CN=PikuDev") {
    Write-Warning "Built with development placeholder Publisher (CN=PikuDev). Before uploading to Microsoft Partner Center, copy packaging\msix\store-identity.example.json to packaging\msix\store-identity.local.json with your Partner Center Identity Name & Publisher and re-run this script."
}

# 7. Optional self-signing for local sideload testing
if ($SelfSign) {
    if (-not (Test-Path $SignTool)) {
        throw "signtool.exe not found in $SdkBinDir"
    }
    $Cert = Get-ChildItem Cert:\CurrentUser\My |
        Where-Object { $_.Subject -eq $Publisher -and $_.HasPrivateKey -and $_.NotAfter -gt (Get-Date) } |
        Select-Object -First 1

    if (-not $Cert) {
        Write-Host "==> Creating local self-signed dev certificate for subject: $Publisher"
        $Cert = New-SelfSignedCertificate `
            -Type Custom `
            -Subject $Publisher `
            -KeyUsage DigitalSignature `
            -FriendlyName "Piku Local MSIX Dev Cert" `
            -CertStoreLocation "Cert:\CurrentUser\My" `
            -TextExtension @("2.5.29.37={text}1.3.6.1.5.5.7.3.3", "2.5.29.19={text}")
    }

    $DevMsixPath = Join-Path $BundleOutDir "Piku_${ShortVer}_x64_dev-signed.msix"
    Copy-Item -Force $MsixPath $DevMsixPath
    & $SignTool sign /fd SHA256 /sha1 $Cert.Thumbprint $DevMsixPath
    if ($LASTEXITCODE -ne 0) { throw "signtool sign failed ($LASTEXITCODE)" }

    Write-Host "  Dev-Signed MSIX : $DevMsixPath"
    Write-Host "  Cert Thumbprint : $($Cert.Thumbprint)"
    Write-Host "  Note: Trust the cert in LocalMachine\TrustedPeople (Admin) to sideload locally."
}
