@echo off
chcp 65001 >nul
cd /d "%~dp0"
node scripts\neon-referees.js check
pause
