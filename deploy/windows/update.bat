@echo off
setlocal
cd /d "%~dp0"
rem Updates the program and the page from a folder that holds the new files. Never touches .env or data.
rem Use: drag the folder with the new files onto this file, or run it and paste the folder path.
rem Run it as Administrator if Executor was installed with install-autostart.ps1.

set "SRC=%~1"
if "%SRC%"=="" set /p SRC=Folder with the new Executor.exe and web folder:
set "SRC=%SRC:"=%"
if "%SRC:~-1%"=="\" set "SRC=%SRC:~0,-1%"

if not exist "%SRC%\Executor.exe" (
  echo Could not find Executor.exe in "%SRC%". Nothing was changed.
  pause & exit /b 1
)
if not exist "%SRC%\web\index.html" if not exist "%SRC%\web\dist\index.html" (
  echo Could not find the web\dist page in "%SRC%". Nothing was changed.
  pause & exit /b 1
)
if /i "%SRC%"=="%~dp0" (
  echo That is the folder Executor already runs from. Pick the folder with the NEW files.
  pause & exit /b 1
)

echo Stopping Executor...
schtasks /query /tn Executor >nul 2>&1 && schtasks /end /tn Executor >nul 2>&1
taskkill /F /IM Executor.exe >nul 2>&1
timeout /t 2 /nobreak >nul

copy /Y "%SRC%\Executor.exe" "%~dp0Executor.exe" >nul
if errorlevel 1 (
  echo Could not replace Executor.exe. It may still be running, or you need to run this as Administrator.
  pause & exit /b 1
)
robocopy "%SRC%\web\dist" "%~dp0web\dist" /MIR /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
  echo Could not copy the web page files.
  pause & exit /b 1
)

echo Updated. Your .env and data folder were left as they were.
schtasks /query /tn Executor >nul 2>&1
if not errorlevel 1 (
  schtasks /run /tn Executor >nul 2>&1
  echo Executor restarted in the background. Reload the page with Ctrl+F5.
) else (
  start "Executor" "%~dp0Executor.exe"
  echo Executor started in a new window. Reload the page with Ctrl+F5.
)
timeout /t 4 >nul
