@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || (echo Install Node.js 24 first. & pause & exit /b 1)
if not exist node_modules\ws\package.json call npm ci
if not exist node_modules\ws\package.json (echo Check your internet connection and run npm ci. & pause & exit /b 1)
echo When CricPulse is ready, open http://localhost:3000
call npm start
pause
