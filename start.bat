@echo off
chcp 65001 >nul
cd /d "%~dp0"

:: Kiểm tra Node.js
node --version >nul 2>&1
if %errorlevel% neq 0 (
    echo.
    echo  [LOI] Khong tim thay Node.js
    echo  Tai Node.js tai: https://nodejs.org
    echo.
    pause
    exit /b 1
)

:: Khởi động ngầm không giữ terminal
start "" wscript //nologo "%~dp0MemoFlash.vbs"
exit
