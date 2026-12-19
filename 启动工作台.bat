@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [Open Translator] 正在启动工作台 (Node 3210)...
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有找到 node 命令。请先安装 Node.js 18.18+ (https://nodejs.org) 并勾选 Add to PATH。
  pause
  exit /b 1
)
start "OpenTranslator-Web" cmd /k node src\server.js
timeout /t 2 /nobreak >nul
start http://127.0.0.1:3210
echo 已启动，浏览器会自动打开 http://127.0.0.1:3210 。关闭弹出的命令行窗口即可停止服务。
