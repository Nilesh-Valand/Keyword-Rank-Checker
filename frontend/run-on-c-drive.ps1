# Run the frontend entirely from C: when D: has no free space.
$ErrorActionPreference = "Stop"

$source = "D:\GITHUB\key-word\frontend"
$target = Join-Path $env:LOCALAPPDATA "key-word-frontend-run"

Write-Host "Preparing frontend workspace on C: at $target"

Get-Process node -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

if (Test-Path $target) {
    Remove-Item -Recurse -Force $target
}

New-Item -ItemType Directory -Path $target -Force | Out-Null

$files = @(
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "next.config.ts",
    "next-env.d.ts",
    "postcss.config.mjs",
    "eslint.config.mjs",
    ".env.local"
)

foreach ($file in $files) {
    $from = Join-Path $source $file
    if (Test-Path $from) {
        Copy-Item $from (Join-Path $target $file)
    }
}

Copy-Item (Join-Path $source "app") (Join-Path $target "app") -Recurse

Set-Location $target
$env:NPM_CONFIG_CACHE = Join-Path $env:LOCALAPPDATA "npm-cache"

Write-Host "Installing dependencies on C:..."
npm install
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "Starting dev server from C: workspace..."
Write-Host "Open http://localhost:3000 after it starts."
npm run dev
