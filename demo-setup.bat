@echo off
chcp 65001 >nul
title النسخة التجريبية
cd /d "%~dp0"
node scripts\neon-demo.js setup
pause
