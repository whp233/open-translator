@echo off
chcp 65001 >nul
cd /d %~dp0
echo [Open Translator] 停止旧的 worker / 工作台...
for %%P in (8765 3210) do (
  for /f "tokens=5" %%a in ('netstat -ano ^| findstr /r /c:":%%P " ^| findstr LISTENING') do taskkill /PID %%a /f >nul 2>nul
)
timeout /t 1 /nobreak >nul
echo [Open Translator] 启动视觉节点（CTD + LaMa）...
start "OpenTranslator-VisionWorker" cmd /k "worker\.venv\Scripts\python.exe" worker\server.py
timeout /t 2 /nobreak >nul
echo [Open Translator] 启动汉化工作台...
start "OpenTranslator-Web" cmd /k node src\server.js
timeout /t 2 /nobreak >nul
start http://127.0.0.1:3210
echo 两个黑窗口 = 视觉节点 + 工作台；关掉窗口即停止服务。
exit /b 0