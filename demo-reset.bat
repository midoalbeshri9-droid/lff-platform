@echo off
chcp 65001 >nul
title اعادة تهيئة النسخة التجريبية
cd /d "%~dp0"
node scripts\neon-demo.js reset
pause
