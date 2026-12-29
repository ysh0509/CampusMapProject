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
echo 3. Local administrator (existing PostgreSQL/PostGIS)
set /p MODE="Choose 1, 2 or 3: "
if "%MODE%"=="2" (call npm run local:setup:docker) else if "%MODE%"=="3" (call npm run local:setup:native) else if "%MODE%"=="1" (echo Open http://127.0.0.1:4174/ & call npm start) else (echo Invalid selection)
pause
