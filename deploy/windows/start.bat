@echo off
cd /d "%~dp0"
if not exist .env (
  copy .env.example .env >nul
  echo .env was created. Open it in Notepad, fill in your key, client code, PIN and TOTP secret, then run start.bat again.
  notepad .env
  exit /b
)
Executor.exe
pause
