@echo off
rem Development convenience: build the page, start the server, open the browser.
cd /d "%~dp0\.."
if not exist .env copy .env.example .env >nul
if not exist web\node_modules (cd web && call npm ci && cd ..)
cd web && call npm run build && cd ..
start "" http://127.0.0.1:8787
cargo run --release
