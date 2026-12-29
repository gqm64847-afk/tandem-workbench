@echo off
cd /d "%~dp0"
if exist "release\Tandem-0.8.2\Tandem.exe" (
  start "" "release\Tandem-0.8.2\Tandem.exe"
  exit /b
)
powershell.exe -NoProfile -Command "Start-Process -FilePath (Get-Command node.exe -CommandType Application).Source -ArgumentList 'server/start.mjs','--desktop' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden -ErrorAction Stop"
if errorlevel 1 pause
