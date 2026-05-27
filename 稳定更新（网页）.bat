@echo off
setlocal

echo =====================================
echo   Build and deploy web frontend
echo =====================================

:: ================= Config =================
set SERVER_USER=root
set SERVER_IP=47.122.65.105
set REMOTE_DIR=/opt/docker/clinical_project/frontend-dist2
:: ==========================================

echo.
echo [1/4] Running npm run build...
call npm run build
if %errorlevel% neq 0 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
)

echo.
echo [2/4] Checking remote deploy path...
if "%REMOTE_DIR%"=="" (
    echo [ERROR] REMOTE_DIR is empty.
    pause
    exit /b 1
)

ssh %SERVER_USER%@%SERVER_IP% "mkdir -p '%REMOTE_DIR%'"
if %errorlevel% neq 0 (
    echo [ERROR] SSH failed or remote directory cannot be created.
    pause
    exit /b 1
)

echo.
echo [3/4] Cleaning old remote files...
ssh %SERVER_USER%@%SERVER_IP% "test -d '%REMOTE_DIR%' && find '%REMOTE_DIR%' -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +"
if %errorlevel% neq 0 (
    echo [ERROR] Failed to clean remote directory.
    pause
    exit /b 1
)

echo.
echo [4/4] Uploading dist files...
scp -r dist/* %SERVER_USER%@%SERVER_IP%:%REMOTE_DIR%/
if %errorlevel% neq 0 (
    echo [ERROR] Upload failed.
    pause
    exit /b 1
)

echo.
echo =====================================
echo   Deploy completed.
echo   Remote path: %REMOTE_DIR%
echo =====================================
pause
