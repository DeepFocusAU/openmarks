@echo off
title OpenMarks
cd /d "%~dp0"
if exist app\node.exe if not exist pieces\app.zip.00 goto run
if not exist pieces\app.zip.00 goto missing
echo Setting up OpenMarks. This takes about a minute, and only happens once.
copy /b pieces\app.zip.* app.zip >nul || goto failed
if exist app rmdir /s /q app
mkdir app
tar -xf app.zip -C app || goto failed
del app.zip
del pieces\app.zip.*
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
