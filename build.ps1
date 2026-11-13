# build.ps1 - copies shared/ (code, panel, icons and vendored files common to
# both browsers) into chrome/ and firefox/. Those folders are otherwise
# complete extensions: their manifest.json and background.js are
# browser-specific and never touched by this script.
#
#   .\build.ps1            copy shared/ into chrome/ and firefox/
#   .\build.ps1 -Package   also create dist\finderweb-<browser>-<version>.zip
#
# The zips are written with forward slashes in their entry names.
# Compress-Archive in Windows PowerShell 5.1 writes backslashes, which
# Firefox and the extension stores reject.

param([switch]$Package)

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
$shared = Join-Path $root "shared"
$targets = @("chrome", "firefox")

# Each item lives directly under shared/ and is mirrored into each target at
# the same relative path (shared/lib -> chrome/lib), because manifest paths
# are resolved from the extension root.
$items = @("lib", "panel", "vendor", "icons", "content.js")

foreach ($target in $targets) {
    $targetRoot = Join-Path $root $target
    if (-not (Test-Path $targetRoot)) {
        Write-Warning "Skipping '$target': folder does not exist ($targetRoot)"
        continue
    }

    foreach ($item in $items) {
        $src = Join-Path $shared $item
        $dst = Join-Path $targetRoot $item

        if (-not (Test-Path $src)) {
            Write-Warning "Skipping missing source: $src"
            continue
        }

        if (Test-Path $dst) {
            Remove-Item $dst -Recurse -Force
        }

        Copy-Item $src $dst -Recurse -Force
    }

    Write-Host "Synced shared/ -> $target/"
}

if ($Package) {
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $dist = Join-Path $root "dist"
    New-Item -ItemType Directory -Force -Path $dist | Out-Null

    foreach ($target in $targets) {
        $targetRoot = (Resolve-Path (Join-Path $root $target)).Path.TrimEnd('\')
        $manifest = Get-Content (Join-Path $targetRoot "manifest.json") -Raw | ConvertFrom-Json
        $zipPath = Join-Path $dist ("finderweb-{0}-{1}.zip" -f $target, $manifest.version)
        if (Test-Path $zipPath) {
            Remove-Item $zipPath -Force
        }

        $zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
        try {
            Get-ChildItem $targetRoot -Recurse -File | Sort-Object FullName | ForEach-Object {
                $entryName = $_.FullName.Substring($targetRoot.Length + 1).Replace('\', '/')
                [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                    $zip, $_.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
            }
        }
        finally {
            $zip.Dispose()
        }
        Write-Host "Packaged $target/ -> dist\$(Split-Path $zipPath -Leaf)"
    }
}

Write-Host "Done."
