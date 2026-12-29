# Share archive validation and the package allowlist with the desktop build.
$ErrorActionPreference = 'Stop'
& (Join-Path (Split-Path $PSScriptRoot -Parent) 'desktop\package.ps1') -Web
