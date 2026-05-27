@echo off
chcp 65001 >nul
echo =====================================
echo   🚀 开始构建前端、打包并自动上传...
echo =====================================

:: ================= 配置区 =================
:: 请确认这里的服务器 IP 和路径是否正确
set SERVER_USER=root
set SERVER_IP=47.122.65.105
set REMOTE_DIR=/opt/docker/clinical_project/app_update/quiz/release
:: ==========================================

:: 1. 执行 Vite 打包
echo.
echo [1/4] 正在执行 npm run build...
call npm run build
if %errorlevel% neq 0 (
    echo [错误] Vite 构建失败，请检查前端代码！
    pause
    exit /b
)

:: 2. 获取时间戳并生成 version.json
echo.
echo [2/4] 正在生成 version.json...
for /f "delims=" %%i in ('powershell -command "[datetimeoffset]::UtcNow.ToUnixTimeSeconds()"') do set VERSION_CODE=%%i
for /f "delims=" %%j in ('powershell -command "Get-Date -Format 'yyyy.MM.dd.HHmm'"') do set VERSION_NAME=%%j

(
echo {
echo   "versionCode": %VERSION_CODE%,
echo   "versionName": "1.0.%VERSION_NAME%",
echo   "downloadUrl": "https://update.mol6021023.site/quiz/release/dist.zip"
echo }
) > dist\version.json

:: 3. 将整个 dist 目录打包为 dist.zip
echo.
echo [3/4] 正在打包 dist.zip ...
if exist dist.zip del dist.zip
powershell -command "Compress-Archive -Path dist\* -DestinationPath dist.zip -Force"

:: 4. 自动上传到服务器
echo.
echo [4/4] 正在上传文件到服务器 (%SERVER_IP%)...
:: 先用 ssh 确保服务器上的目标文件夹存在（防止因目录不存在导致上传失败）
ssh %SERVER_USER%@%SERVER_IP% "mkdir -p %REMOTE_DIR%"

:: 使用 scp 命令同时上传 zip 和 json 文件
scp dist.zip dist\version.json %SERVER_USER%@%SERVER_IP%:%REMOTE_DIR%/

if %errorlevel% neq 0 (
    echo [错误] 文件上传失败，请检查网络或 SSH 密钥配置！
    pause
    exit /b
)

echo.
echo =====================================
echo   ✅ 打包并自动上传全部完成！
echo   版本号 (versionCode) : %VERSION_CODE%
echo   显示版本 (versionName): 1.0.%VERSION_NAME%
echo   文件已部署至: %REMOTE_DIR%
echo =====================================
pause