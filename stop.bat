@echo off
chcp 65001 >nul
setlocal

set "ROOT_DIR=%~dp0"
set "PYTHON_CMD="

where py >nul 2>&1
if %errorlevel%==0 (
    py -3 --version >nul 2>&1
    if %errorlevel%==0 set "PYTHON_CMD=py -3"
)

if "%PYTHON_CMD%"=="" (
    where python >nul 2>&1
    if %errorlevel%==0 set "PYTHON_CMD=python"
)

if "%PYTHON_CMD%"=="" (
    echo [错误] 未检测到 Python 3。
    pause
    exit /b 1
)

%PYTHON_CMD% "%ROOT_DIR%scripts\launcher.py" stop
if %errorlevel% neq 0 (
    pause
    exit /b %errorlevel%
)

endlocal
