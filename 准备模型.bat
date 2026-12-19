@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [Open Translator] 正在准备模型（CTD ~95MB / LaMa ~200MB，走 hf-mirror 镜像）...
node scripts\prepare-models.mjs
echo.
echo 完成。按任意键关闭。
pause >nul
