@echo off
chcp 65001 >nul
echo [Open Translator] 正在启动本地视觉节点 (4GB 低内存模式)...
set OT_LOW_MEM=1
start "OpenTranslator-VisionWorker" cmd /k python worker\server.py

timeout /t 2 /nobreak >nul
echo [Open Translator] 正在启动本地工作台...
start "OpenTranslator-Web" cmd /k node src\server.js

timeout /t 2 /nobreak >nul
start http://127.0.0.1:3210
echo 已启动！关闭对应命令行窗口即可退出服务。
