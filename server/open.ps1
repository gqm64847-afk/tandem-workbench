$ErrorActionPreference = 'Stop'
$url = $env:TANDEM_WINDOW_URL
if ($url -notmatch '^http://127\.0\.0\.1:\d+/\?launch=[a-zA-Z0-9_-]+$') { throw "Invalid launch URL" }
Remove-Item Env:TANDEM_WINDOW_URL
$browser = @(
    "$([Environment]::GetFolderPath('ProgramFilesX86'))\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe"
) | Where-Object {Test-Path -LiteralPath $_} | Select-Object -First 1
if ($browser) {
    Start-Process -FilePath $browser -ArgumentList "--app=$url","--window-size=1440,940"
} else {
    Start-Process $url
}
