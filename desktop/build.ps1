param(
  [switch] $Smoke,
  [string] $WebViewSdk = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = Split-Path -Path $PSScriptRoot -Parent
if (!$WebViewSdk) { $WebViewSdk = Join-Path $root '.tmp\webview' }
$managed = Join-Path $WebViewSdk 'lib\net462'
$csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$node = (Get-Command 'node.exe' -CommandType Application).Source
$nodeVersion = & $node -p 'process.version'
$nodeLicense = Join-Path $PSScriptRoot "node-$nodeVersion-LICENSE.txt"
if (!(Test-Path -LiteralPath $nodeLicense)) { $nodeLicense = Join-Path (Split-Path $node) 'LICENSE' }
if (!(Test-Path -LiteralPath $nodeLicense)) { throw "No license for Node $nodeVersion in desktop/ or next to node.exe" }
if ((& $node -p 'process.arch') -ne 'x64') { throw 'Building the x64 desktop package requires x64 Node.js.' }

$target = Join-Path $root 'release\Tandem-0.8.3'
if ($Smoke) {
  $target = Join-Path $root ('.tmp\desktop-smoke-' + [guid]::NewGuid().ToString('N'))
}
foreach ($sub in @('', 'dist', 'server', 'licenses')) {
  $folder = if ($sub) { Join-Path $target $sub } else { $target }
  New-Item -ItemType Directory -Path $folder -Force | Out-Null
}
$icon = Join-Path $target 'Tandem.ico'
if (-not ('TandemIcon' -as [type])) {
  Add-Type -Path (Join-Path $PSScriptRoot 'Icon.cs') -ReferencedAssemblies System.Drawing
}
[TandemIcon]::Write($icon)

$exe = Join-Path $target 'Tandem.exe'
$manifest = Join-Path $PSScriptRoot 'app.manifest'
$compilerOptions = @(
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
  "/out:$exe", "/win32manifest:$manifest", "/win32icon:$icon",
  '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll', '/reference:System.Security.dll'
)
if ($Smoke) { $compilerOptions += '/define:SMOKE' }
foreach ($asm in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll')) {
  $dll = Join-Path $managed $asm
  $compilerOptions += "/reference:$dll"
  Copy-Item -LiteralPath $dll -Destination $target -Force
}
& $csc @compilerOptions (Join-Path $PSScriptRoot 'Tandem.cs') (Join-Path $PSScriptRoot 'DesktopState.cs') (Join-Path $PSScriptRoot 'FolderPicker.cs') (Join-Path $PSScriptRoot 'UploadLocation.cs')
if ($LASTEXITCODE -ne 0) { throw 'Tandem compilation failed.' }
Copy-Item -LiteralPath (Join-Path $WebViewSdk 'runtimes\win-x64\native\WebView2Loader.dll') -Destination $target -Force
Copy-Item -LiteralPath $node -Destination (Join-Path $target 'node.exe') -Force
Copy-Item -LiteralPath $nodeLicense -Destination (Join-Path $target 'licenses\Node-LICENSE.txt') -Force
foreach ($file in @('LICENSE','NOTICE')) {
  Copy-Item -LiteralPath (Join-Path $WebViewSdk "$file.txt") -Destination (Join-Path $target "licenses\WebView2-$file.txt") -Force
}
Copy-Item -LiteralPath (Join-Path $root 'dist\index.html') -Destination (Join-Path $target 'dist') -Force
& $node (Join-Path $PSScriptRoot 'notices.mjs') (Join-Path $target 'licenses\Frontend.txt')
if ($LASTEXITCODE -ne 0) { throw 'Frontend notices could not be assembled.' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Guide.txt') -Destination $target -Force
if ($Smoke) {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'smoke.mjs') -Destination (Join-Path $target 'server\start.mjs')
  Copy-Item -LiteralPath (Join-Path $root 'src\desktop.ts') -Destination $target
  foreach ($stage in @('write','read','app','migrate','corrupt','ui-write','ui-read')) {
    if ($stage -eq 'migrate' -or $stage -eq 'ui-write') {
      $previousTarget = $target
      # A new install directory gives the real React workflow a fresh WebView and DPAPI profile.
      $uiTarget = Join-Path $root ('.tmp\desktop-ui-' + [guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $uiTarget | Out-Null
      foreach ($item in @('Tandem.exe','node.exe','desktop.ts','dist','server','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll')) {
        Copy-Item -LiteralPath (Join-Path $target $item) -Destination $uiTarget -Recurse
      }
      $target = $uiTarget
      $exe = Join-Path $target 'Tandem.exe'
    }
    $statePath = Join-Path $target 'test-profile\state-v7.bin'
    if ($stage -eq 'migrate') {
      $legacyPath = Join-Path $target 'test-profile\state-v6.bin'
      New-Item -ItemType Directory -Path (Split-Path $legacyPath) -Force | Out-Null
      Copy-Item -LiteralPath (Join-Path $previousTarget 'test-profile\state-v7.bin') -Destination $legacyPath
      $before = (Get-FileHash -LiteralPath $legacyPath).Hash
    }
    if ($stage -eq 'corrupt') {
      [System.IO.File]::WriteAllText($statePath, 'invalid-dpapi-data')
    }
    Set-Content -LiteralPath (Join-Path $target 'test-stage.txt') -Encoding Ascii -Value $stage
    $child = Start-Process -FilePath $exe -WorkingDirectory $target -WindowStyle Hidden -PassThru
    if (!$child.WaitForExit(45000)) {
      $child.Kill()
      throw "Desktop smoke test timed out ($stage)."
    }
    if ($child.ExitCode -ne 0) { throw "WebView2 smoke test failed ($stage), exit code $($child.ExitCode)." }
    if (($stage -like 'ui-*') -and !(Test-Path -LiteralPath (Join-Path $target "test-passed-$stage.txt"))) {
      throw "React desktop draft and theme check failed ($stage)."
    }
    if (!(Test-Path -LiteralPath (Join-Path $target "test-ready-$stage.txt")) -or !(Test-Path -LiteralPath (Join-Path $target "test-exit-$stage.txt"))) {
      throw "Smoke server did not observe startup and clean shutdown ($stage)."
    }
    if ($stage -eq 'write') {
      if (!(Test-Path -LiteralPath (Join-Path $target 'test-reactivated.txt'))) {
        throw 'The original window did not receive an activation.'
      }
      $stored = [System.IO.File]::ReadAllBytes($statePath)
      if ([System.Text.Encoding]::UTF8.GetString($stored).Contains('latest-before-close')) {
        throw 'Plain-text draft detected on disk.'
      }
      Add-Type -AssemblyName System.Security
      $state = [System.Security.Cryptography.ProtectedData]::Unprotect($stored, $null, 'CurrentUser')
      if (([System.Text.Encoding]::UTF8.GetString($state) | ConvertFrom-Json).draft -ne 'latest-before-close') {
        throw 'The most recent draft was not committed before closing.'
      }
    }
    if ($stage -eq 'migrate') {
      if ((Get-FileHash -LiteralPath $legacyPath).Hash -ne $before -or !(Test-Path -LiteralPath $statePath)) {
        throw 'Failed to isolate the previous release state.'
      }
      $upgraded = [System.Security.Cryptography.ProtectedData]::Unprotect([System.IO.File]::ReadAllBytes($statePath), $null, 'CurrentUser')
      if (([System.Text.Encoding]::UTF8.GetString($upgraded) | ConvertFrom-Json).draft -ne 'latest-before-close') {
        throw 'Upgrade did not restore the existing draft.'
      }
    }
    if (($stage -eq 'corrupt') -and ([System.IO.File]::ReadAllText($statePath) -ne 'invalid-dpapi-data')) {
      throw 'A damaged file was overwritten.'
    }
  }
  Write-Output 'Desktop smoke OK (single instance, folder dialog settings, WebView2 file drag/drop, DPAPI, close flush, restart, damaged file preservation, isolated UI, read-only upgrade, two React drafts and theme restored, quota preference and provider UI, Agent relay, clean stdin close).'
} else {
  & (Join-Path $PSScriptRoot 'copy-server.ps1') -root $root -target $target
  Write-Output "Desktop ready: $exe"
}
