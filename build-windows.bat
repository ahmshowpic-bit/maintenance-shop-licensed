@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Install the LTS version from https://nodejs.org
  pause
  exit /b 1
)
echo [1/3] Installing packages...
call npm run install:all
if errorlevel 1 goto fail
echo [2/3] Type checking...
call npm run typecheck
if errorlevel 1 goto fail
call npm run typecheck:electron
if errorlevel 1 goto fail
echo [3/3] Building exe files...
call npm run dist
if errorlevel 1 goto fail
echo.
echo Done. Files are in the release folder.
explorer release
pause
exit /b 0
:fail
echo.
echo Build failed. Send me a screenshot of the red message above.
pause
exit /b 1
