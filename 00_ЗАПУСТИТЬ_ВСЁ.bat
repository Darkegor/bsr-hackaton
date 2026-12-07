@echo off
setlocal
chcp 65001 >nul
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\guardian.ps1" -Action start
set "RG_RESULT=%ERRORLEVEL%"
if "%GUARDIAN_NO_PAUSE%"=="1" goto done
if not "%RG_RESULT%"=="0" pause
:done
exit /b %RG_RESULT%
