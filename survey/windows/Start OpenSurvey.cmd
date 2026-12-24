@echo off
title OpenSurvey
cd /d "%~dp0"
if exist pieces\app.zip.00 goto unpack
if exist app\php\php.exe goto run
goto missing
:unpack
echo Setting up OpenSurvey. This takes a few seconds, and only happens after a new version arrives.
copy /b pieces\app.zip.* app.zip >nul
if not exist app.zip goto failed
if exist app.new rmdir /s /q app.new
mkdir app.new
tar -xf app.zip -C app.new || goto failed
if not exist app.new\php\php.exe goto failed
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
if not exist "%SystemRoot%\System32\vcruntime140.dll" goto runtime
cd app\php
php.exe ..\windows\launch.php %1
if errorlevel 1 pause
exit /b
:runtime
echo OpenSurvey needs a free Microsoft component that this computer doesn't have yet. Its download starts in your browser now.
echo Install it, then start OpenSurvey again.
start "" "https://aka.ms/vs/17/release/vc_redist.x64.exe"
pause
exit /b 1
:missing
echo The "pieces" folder is missing or incomplete, so OpenSurvey can't be set up.
echo If you opened this from inside the ZIP file, right-click the ZIP, choose Extract All, and start it from the folder that makes.
pause
exit /b 1
:failed
echo OpenSurvey couldn't be unpacked. Check that there is 1 GB free on this disk, then try again.
pause
exit /b 1
:running
echo OpenSurvey is still running. Close its other black window, then start it again to finish the update.
pause
exit /b 1
