<#
.SYNOPSIS
  Builds the page and a release Executor.exe and assembles a folder you can copy to the Windows VPS.
.PARAMETER Out
  Where to put the package. It is wiped and rebuilt every time. Default: <repo>\dist-vps
#>
param([string]$Out = "")

$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
if (-not $Out) { $Out = Join-Path $root "dist-vps" }

Push-Location (Join-Path $root "web")
npm ci --no-audit --no-fund
if ($LASTEXITCODE) { throw "npm ci failed" }
npm run build
if ($LASTEXITCODE) { throw "web build failed" }
Pop-Location

# crt-static: the exe needs nothing installed on the VPS
$env:RUSTFLAGS = "-C target-feature=+crt-static"
Push-Location $root
cargo build --release --locked
if ($LASTEXITCODE) { throw "cargo build failed" }
$target = (cargo metadata --no-deps --format-version 1 | ConvertFrom-Json).target_directory
Pop-Location
$exe = Join-Path $target "release\angel-executor.exe"

if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory (Join-Path $Out "web") | Out-Null
Copy-Item $exe (Join-Path $Out "Executor.exe")
Copy-Item (Join-Path $root "web\dist") (Join-Path $Out "web\dist") -Recurse
Copy-Item (Join-Path $root ".env.example") (Join-Path $Out ".env.example")
Copy-Item (Join-Path $root "deploy\windows\*") $Out

# Windows batch and PowerShell files must have Windows line endings or cmd.exe cannot run them
Get-ChildItem $Out -File | Where-Object { $_.Extension -in ".bat", ".ps1", ".txt" } | ForEach-Object {
  $c = [IO.File]::ReadAllText($_.FullName) -replace '\r?\n', "`r`n"
  [IO.File]::WriteAllText($_.FullName, $c, (New-Object Text.UTF8Encoding($false)))
}
Write-Host "Package ready: $Out"
