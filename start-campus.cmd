@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || (echo Node.js 24 is required. & pause & exit /b 1)
if not exist node_modules\pg\package.json (
  echo Installing repository dependencies with npm ci...
  call npm ci || (pause & exit /b 1)
)
echo 1. Public reference map (no database required)
echo 2. Local administrator and database (Docker Desktop)
set /p MODE="Choose 1 or 2: "
if "%MODE%"=="2" (call npm run local:setup:docker) else (echo Open http://127.0.0.1:4174/ & call npm start)
pause
