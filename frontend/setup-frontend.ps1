# Work around low D: drive space by storing heavy folders on C:.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$localRoot = Join-Path $env:LOCALAPPDATA "key-word-frontend"
$nodeModulesLink = Join-Path $PSScriptRoot "node_modules"
$nextLink = Join-Path $PSScriptRoot ".next"
$nodeModulesTarget = Join-Path $localRoot "node_modules"
$nextTarget = Join-Path $localRoot ".next"

function Remove-LinkOrFolder {
    param([string]$Path)
    if (-not (Test-Path $Path)) { return }
    $item = Get-Item $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        cmd /c rmdir "$Path"
    } else {
        Remove-Item -Recurse -Force $Path
    }
}

Write-Host "Stopping stray Node processes..."
Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

New-Item -ItemType Directory -Path $localRoot -Force | Out-Null

Remove-LinkOrFolder $nextLink
Remove-LinkOrFolder $nodeModulesLink
if (Test-Path $nodeModulesTarget) { Remove-Item -Recurse -Force $nodeModulesTarget }
if (Test-Path $nextTarget) { Remove-Item -Recurse -Force $nextTarget }

New-Item -ItemType Directory -Path $nodeModulesTarget -Force | Out-Null
New-Item -ItemType Directory -Path $nextTarget -Force | Out-Null
cmd /c mklink /J "$nodeModulesLink" "$nodeModulesTarget" | Out-Null
cmd /c mklink /J "$nextLink" "$nextTarget" | Out-Null

$env:TEMP = Join-Path $env:LOCALAPPDATA "Temp"
$env:TMP = $env:TEMP
$env:NPM_CONFIG_CACHE = Join-Path $env:LOCALAPPDATA "npm-cache"

Write-Host "node_modules -> $nodeModulesTarget"
Write-Host "Cleaning npm cache..."
npm cache clean --force

Write-Host "Installing dependencies..."
npm install
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Starting dev server..."
npm run dev
