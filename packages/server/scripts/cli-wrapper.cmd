@echo off
setlocal EnableExtensions DisableDelayedExpansion
for %%I in ("%~dp0..") do set "AZITO_ROOT=%%~fI"
if not exist "%AZITO_ROOT%\hub\current.txt" goto :notinstalled
rem current.txt must be exactly a version such as v0.12.0: a line that is anything else (a BOM, UTF-16, spaces) is refused here.
rem `find` gives every line a CRLF first (`findstr /x` needs one): a file written with LF or with no line end reads the same.
type "%AZITO_ROOT%\hub\current.txt" | "%SystemRoot%\System32\find.exe" /v "" | "%SystemRoot%\System32\findstr.exe" /r /x /v /c:"v*[0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*[-+.0-9A-Za-z]*" >nul
if not errorlevel 1 goto :badpointer
set "AZITO_VER="
set /p AZITO_VER=<"%AZITO_ROOT%\hub\current.txt"
if not defined AZITO_VER goto :badpointer
set "AZITO_HUB=%AZITO_ROOT%\hub\%AZITO_VER%"
if not exist "%AZITO_HUB%\node.exe" goto :missinghub
rem v0.14 and later carry their own commands, so this file does not change with them.
if exist "%AZITO_HUB%\cli.cmd" goto :delegate
set "AZITO_CMD=%~1"
if /i "%AZITO_CMD%"=="start" goto :start
if /i "%AZITO_CMD%"=="stop" goto :stop
if /i "%AZITO_CMD%"=="restart" goto :restart
if /i "%AZITO_CMD%"=="status" goto :status
if /i "%AZITO_CMD%"=="run" goto :run
if /i "%AZITO_CMD%"=="token" goto :forward
if /i "%AZITO_CMD%"=="misao" goto :forward
if /i "%AZITO_CMD%"=="service" goto :forward
if /i "%AZITO_CMD%"=="version" goto :version
if not defined AZITO_CMD goto :usage
setlocal EnableDelayedExpansion
echo Unknown command: !AZITO_CMD! 1>&2
echo. 1>&2
echo Usage: azito {start^|stop^|restart^|status^|run^|token show^|token rotate^|misao status^|service status^|version} 1>&2
exit /b 1

:delegate
"%AZITO_HUB%\cli.cmd" %*
exit /b %ERRORLEVEL%

:forward
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" %*
exit /b %ERRORLEVEL%

:start
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" service start
exit /b %ERRORLEVEL%

:stop
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" service stop
exit /b %ERRORLEVEL%

:restart
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" service restart
exit /b %ERRORLEVEL%

:status
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" service status
exit /b %ERRORLEVEL%

:run
rem The hub in this window (Ctrl+C stops it), not as the Task Scheduler task: for a first look, or an install made with -NoService.
if not exist "%AZITO_HUB%\run.ps1" goto :missinghub
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%AZITO_HUB%\run.ps1"
exit /b %ERRORLEVEL%

:version
echo current: %AZITO_VER%
<nul set /p "=bundle:  "
"%AZITO_HUB%\node.exe" "%AZITO_HUB%\azito-hub.cjs" --version
exit /b %ERRORLEVEL%

:usage
echo Usage: azito {start^|stop^|restart^|status^|run^|token show^|token rotate^|misao status^|service status^|version}
exit /b 0

:notinstalled
rem The messages below print paths through delayed expansion, so & ^ ( ) in a path are not run as cmd syntax.
setlocal EnableDelayedExpansion
echo ERROR: AZITO not found at !AZITO_ROOT!\hub\current.txt 1>&2
echo Run install.ps1 first. 1>&2
exit /b 1

:badpointer
setlocal EnableDelayedExpansion
echo ERROR: !AZITO_ROOT!\hub\current.txt must hold one version such as v0.12.0 (ASCII, no BOM, no spaces). 1>&2
echo Write it from PowerShell with [System.IO.File]::WriteAllText(path, 'v0.12.0'), or delete it and run install.ps1 again. 1>&2
exit /b 1

:missinghub
setlocal EnableDelayedExpansion
echo ERROR: the hub folder !AZITO_HUB! is incomplete (node.exe or run.ps1 is missing) or current.txt names a version that is not installed. 1>&2
echo Check !AZITO_ROOT!\hub\current.txt, or delete it and run install.ps1 again. 1>&2
exit /b 1
