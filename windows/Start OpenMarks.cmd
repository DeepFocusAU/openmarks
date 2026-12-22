@echo off
title OpenMarks
cd /d "%~dp0"
if exist pieces\app.zip.00 goto unpack
if exist app\node.exe goto run
goto missing
:unpack
echo Setting up OpenMarks. This takes about a minute, and only happens after a new version arrives.
copy /b pieces\app.zip.* app.zip >nul
if not exist app.zip goto failed
if exist app.new rmdir /s /q app.new
mkdir app.new
tar -xf app.zip -C app.new || goto failed
if not exist app.new\node.exe goto failed
if exist app.old rmdir /s /q app.old
if not exist app goto place
ren app app.old
if exist app goto running
:place
ren app.new app
if not exist app goto failed
del app.zip
del pieces\app.zip.*
if exist app.old rmdir /s /q app.old
:run
app\node.exe --disable-warning=ExperimentalWarning app\windows\launch.ts %1
if errorlevel 1 pause
exit /b
:missing
echo The "pieces" folder is missing or incomplete, so OpenMarks can't be set up.
pause
exit /b 1
:failed
echo OpenMarks couldn't be unpacked. Check that there are 2 GB free on this disk, then try again.
pause
exit /b 1
:running
echo OpenMarks is still running. Close its other black window, then start it again to finish the update.
pause
exit /b 1
