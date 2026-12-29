# Produce a fresh archive and verify every decompressed file against the staged package.
param([switch] $Web)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path $PSScriptRoot -Parent
$version = '0.8.2'
$name = if ($Web) { "Tandem-Web-$version" } else { "Tandem-$version" }
$launcher = if ($Web) { 'TandemWeb' } else { 'Tandem' }
$guide = if ($Web) { 'web\Guide.txt' } else { 'desktop\Guide.txt' }
$release = Join-Path $root 'release'
$package = (Resolve-Path -LiteralPath (Join-Path $release $name)).Path
$archive = Join-Path $release ($name + '-Windows-x64.zip')
$source = Join-Path $package ($launcher + '.exe')
if ((Get-Item -LiteralPath $source).VersionInfo.FileVersion -ne ($version+'.0')) { throw 'Unexpected launcher version.' }
if ([Text.Encoding]::Unicode.GetString([IO.File]::ReadAllBytes($source)) -match 'smoke\.stop|smoke-drop\.bundle|test-stage\.txt') {
  throw 'Refusing to publish a smoke build.'
}
$expected = @{}
if ((Get-FileHash -LiteralPath (Join-Path $root $guide)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $package 'Guide.txt')).Hash) { throw 'Stale guide.' }
$platformFiles = @(( $launcher + '.exe' ), ( $launcher + '.ico' ), 'licenses\Tandem-LICENSE.txt', 'licenses\THIRD_PARTY_NOTICES.md')
foreach ($notice in @('LICENSE','THIRD_PARTY_NOTICES.md')) {
  $nameInPackage = if ($notice -eq 'LICENSE') { 'Tandem-LICENSE.txt' } else { $notice }
  $copy = Join-Path (Join-Path $package 'licenses') $nameInPackage
  if ((Get-FileHash -LiteralPath (Join-Path $root $notice)).Hash -ne (Get-FileHash -LiteralPath $copy).Hash) { throw 'Stale or missing license.' }
}
if (!$Web) {
  $platformFiles += @('WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll',
    'licenses\WebView2-LICENSE.txt','licenses\WebView2-NOTICE.txt')
}
foreach ($item in (Get-ChildItem -LiteralPath $package -Recurse -File -Force)) {
  $path = $item.FullName.Substring($package.Length+1)
  if ($path -notin $platformFiles -and ($path -notmatch '^(?:node\.exe|Guide\.txt|dist\\index\.html|licenses\\(?:Node-LICENSE|Frontend)\.txt|server\\[\w-]+\.(?:mjs|ps1)|node_modules\\node-pty\\(?:LICENSE|package\.json|lib\\(?:(?:worker|shared)\\)?[\w.-]+\.js|prebuilds\\win32-x64\\conpty(?:_console_list)?\.node))$' -or $path -match '\.test\.js$')) {
    throw "Unexpected file in package: $path"
  }
  $hash = (Get-FileHash -LiteralPath $item.FullName).Hash
  if ($path -match '^(dist|server|node_modules)\\') {
    if ((Get-FileHash -LiteralPath (Join-Path $root $path)).Hash -ne $hash) { throw "Stale package file: $path" }
  }
  $expected[$path.Replace('\','/')] = $hash
}
# Every shipped adapter and helper must match the sources, even if a new
# dependency was introduced since the last release.
foreach ($module in (Get-ChildItem -LiteralPath (Join-Path $root 'server') -File | Where-Object { $_.Extension -in '.mjs','.ps1' })) {
  if (!$expected.ContainsKey('server/' + $module.Name)) { throw "Missing module: $($module.Name)" }
}
foreach ($file in $platformFiles) {
  if (!$expected.ContainsKey($file.Replace('\','/'))) { throw "Missing file: $file" }
}
foreach ($required in @('dist/index.html','node.exe','Guide.txt','server/codex.mjs','server/agent-errors.mjs',
  'licenses/Frontend.txt','licenses/Node-LICENSE.txt','server/browser.mjs','server/web-state.mjs',
  'server/pty-host.mjs','server/start.mjs','server/vault.mjs','server/protect.ps1',
  'node_modules/node-pty/lib/index.js','node_modules/node-pty/lib/worker/conoutSocketWorker.js',
  'node_modules/node-pty/prebuilds/win32-x64/conpty.node','node_modules/node-pty/prebuilds/win32-x64/conpty_console_list.node')) {
  if (!$expected.ContainsKey($required)) { throw "Missing file: $required" }
}
$temp = Join-Path $root '.tmp'
New-Item -ItemType Directory -Path $temp -Force | Out-Null
$batch = $name + '.' + [guid]::NewGuid().ToString('N')
$staging = Join-Path $temp ($batch + '.zip')
[IO.Compression.ZipFile]::CreateFromDirectory($package, $staging, [IO.Compression.CompressionLevel]::Optimal, $true)
$zip = [IO.Compression.ZipFile]::OpenRead($staging)
try {
  $count = $zip.Entries.Count
  foreach ($entry in $zip.Entries) {
    $full = $entry.FullName.Replace('\','/')
    if (!$full.StartsWith($name+'/')) { throw "Unexpected archive path: $full" }
    $relative = $full.Substring($name.Length+1)
    if (!$expected.ContainsKey($relative)) { throw "Unexpected archive entry: $relative" }
    $stream = $entry.Open()
    try {
      if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -ne $expected[$relative]) {
        throw "Byte mismatch: $relative"
      }
    } finally { $stream.Dispose() }
    $expected.Remove($relative)
  }
  if ($expected.Count) { throw 'Missing entries in archive.' }
} finally { $zip.Dispose() }
if (Test-Path -LiteralPath $archive) {
  # Windows PowerShell coerces a null backup path into an empty string.
  [IO.File]::Replace($staging, $archive, (Join-Path $temp ($batch + '.previous.zip')))
} else {
  [IO.File]::Move($staging, $archive)
}
$hash = (Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant()
Set-Content -LiteralPath ($archive+'.sha256') -Encoding Ascii -Value ($hash+'  '+(Split-Path -Leaf $archive))
[pscustomobject]@{ Entries=$count; ZipMiB=[Math]::Round((Get-Item -LiteralPath $archive).Length/1MB,1); SHA256=$hash; Archive=$archive }
