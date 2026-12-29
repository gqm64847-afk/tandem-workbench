param([string] $root, [string] $target)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $target 'licenses\Tandem-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $root 'THIRD_PARTY_NOTICES.md') -Destination (Join-Path $target 'licenses\THIRD_PARTY_NOTICES.md') -Force
# Include only the Windows x64 runtime, not the source tree, tests, debug
# symbols or native executables for unrelated platforms.
$pty = Join-Path $root 'node_modules\node-pty'
$ptyDest = Join-Path $target 'node_modules\node-pty'
$platform = 'prebuilds\win32-x64'
foreach ($part in @('lib','lib\worker','lib\shared',$platform)) {
  New-Item -ItemType Directory -Path (Join-Path $ptyDest $part) -Force | Out-Null
}
foreach ($file in @('package.json','LICENSE',"$platform\conpty.node","$platform\conpty_console_list.node")) {
  Copy-Item -LiteralPath (Join-Path $pty $file) -Destination (Join-Path $ptyDest $file) -Force
}
foreach ($module in (Get-ChildItem -LiteralPath (Join-Path $pty 'lib') -Recurse -File -Filter '*.js')) {
  if ($module.Name -like '*.test.js') { continue }
  $relative = $module.FullName.Substring($pty.Length + 1)
  Copy-Item -LiteralPath $module.FullName -Destination (Join-Path $ptyDest $relative) -Force
}
Get-ChildItem -LiteralPath (Join-Path $root 'server') -File |
  Where-Object { $_.Extension -in '.mjs', '.ps1' } |
  Copy-Item -Destination (Join-Path $target 'server') -Force
