param([switch] $Smoke)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Path $PSScriptRoot -Parent
$desktop = Join-Path $root 'desktop'
$target = Join-Path $root 'release\Tandem-Web-0.8.3'
if ($Smoke) { $target = Join-Path $root ('.tmp\web-smoke-' + [guid]::NewGuid().ToString('N')) }
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$node = (Get-Command 'node.exe' -CommandType Application).Source
$version = & $node -p 'process.version'
$license = Join-Path $desktop "node-$version-LICENSE.txt"
if (!(Test-Path -LiteralPath $license)) { $license = Join-Path (Split-Path $node) 'LICENSE' }
if (!(Test-Path -LiteralPath $license)) { throw "No license for Node $version." }
if ((& $node -p 'process.arch') -ne 'x64') { throw 'Use x64 Node.js to package Tandem Web.' }
foreach ($sub in @('dist','server','licenses')) {
  New-Item -Path (Join-Path $target $sub) -ItemType Directory -Force | Out-Null
}
if (-not ('TandemIcon' -as [type])) {
  Add-Type -Path (Join-Path $desktop 'Icon.cs') -ReferencedAssemblies System.Drawing
}
$icon = Join-Path $target 'TandemWeb.ico'
[TandemIcon]::Write($icon)

$exe = Join-Path $target 'TandemWeb.exe'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$options = @(
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
  "/out:$exe", "/win32manifest:$manifest", "/win32icon:$icon",
  '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll', '/reference:System.Security.dll'
)
if ($Smoke) { $options += '/define:SMOKE' }
& $csc @options (Join-Path $PSScriptRoot 'TandemWeb.cs') (Join-Path $desktop 'FolderPicker.cs') (Join-Path $desktop 'UploadLocation.cs')
if ($LASTEXITCODE -ne 0) { throw 'Tandem Web compilation failed.' }
Copy-Item -LiteralPath $node -Destination (Join-Path $target 'node.exe') -Force
Copy-Item -LiteralPath $license -Destination (Join-Path $target 'licenses\Node-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $root 'dist\index.html') -Destination (Join-Path $target 'dist') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Guide.txt') -Destination $target -Force
& $node (Join-Path $desktop 'notices.mjs') (Join-Path $target 'licenses\Frontend.txt')
if ($LASTEXITCODE -ne 0) { throw 'Frontend notices could not be assembled.' }
& (Join-Path $desktop 'copy-server.ps1') -root $root -target $target
Write-Output $target
