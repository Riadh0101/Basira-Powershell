# Builds, tests, publishes a self-contained single-file exe and packs the installer into artifacts\.
param([switch]$SkipTests)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$dotnet = (Get-Command dotnet -ErrorAction SilentlyContinue).Source
if (-not $dotnet) { $dotnet = "$env:ProgramFiles\dotnet\dotnet.exe" }
function Invoke-Step { & $dotnet @args; if ($LASTEXITCODE) { throw "dotnet $($args -join ' ') failed" } }

Invoke-Step build -c Release
if (-not $SkipTests) {
    Invoke-Step test -c Release --no-build
    node tests/e2e/run.mjs; if ($LASTEXITCODE) { throw 'end-to-end tests failed' }
}
Invoke-Step publish src/Basira.App -c Release -r win-x64 --self-contained -o artifacts/publish `
    -p:PublishSingleFile=true -p:IncludeAllContentForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none
Invoke-Step build installer/Basira.wixproj -c Release -o artifacts/installer
Get-ChildItem artifacts/publish/*.exe, artifacts/installer/*.msi | Select-Object FullName, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } }
