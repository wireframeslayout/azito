@echo off
rem The `azito` commands of this version. The installed azito.cmd hands everything to the version in use.
setlocal EnableExtensions DisableDelayedExpansion
for %%I in ("%~dp0.") do (
  set "AZITO_HUB=%%~fI"
  set "AZITO_VER=%%~nxI"
)
set "AZITO_CMD=%~1"
if /i "%AZITO_CMD%"=="start" goto :service
if /i "%AZITO_CMD%"=="stop" goto :service
if /i "%AZITO_CMD%"=="restart" goto :service
if /i "%AZITO_CMD%"=="status" goto :service
if /i "%AZITO_CMD%"=="run" goto :run
if /i "%AZITO_CMD%"=="token" goto :forward
if /i "%AZITO_CMD%"=="client" goto :forward
if /i "%AZITO_CMD%"=="pair" goto :forward
if /i "%AZITO_CMD%"=="misao" goto :forward
if /i "%AZITO_CMD%"=="service" goto :forward
if /i "%AZITO_CMD%"=="db" goto :forward
if /i "%AZITO_CMD%"=="rollback" goto :forward
if /i "%AZITO_CMD%"=="version" goto :version
if not defined AZITO_CMD goto :usage
setlocal EnableDelayedExpansion
echo Unknown command: !AZITO_CMD! 1>&2
echo. 1>&2
goto :usageerror

:service
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" service %AZITO_CMD%
exit /b %ERRORLEVEL%

:forward
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" %*
exit /b %ERRORLEVEL%

:run
rem The hub in this window (Ctrl+C stops it), not as the Task Scheduler task.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%AZITO_HUB%\run.ps1"
exit /b %ERRORLEVEL%

:version
echo current: %AZITO_VER%
<nul set /p "=bundle:  "
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" --version
exit /b %ERRORLEVEL%

:usageerror
call :usage
exit /b 1

:usage
echo Usage: azito {start^|stop^|restart^|status^|run^|token show^|token rotate^|client add^|client list^|client revoke^|pair^|misao status^|service status^|db status^|db confirm^|rollback^|version}
exit /b 0
