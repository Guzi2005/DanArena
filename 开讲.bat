@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title DanArena - 课堂直播
where node.exe >nul 2>nul
if not errorlevel 1 goto HAVE_NODE
set "DANARENA_NODE=D:\NodeJS\node.exe"
if exist "%DANARENA_NODE%" goto LAUNCH
set "DANARENA_NODE=%ProgramFiles%\nodejs\node.exe"
if exist "%DANARENA_NODE%" goto LAUNCH
echo 找不到 Node.js，无法启动课堂直播。
pause
exit /b 1

:HAVE_NODE
set "DANARENA_NODE=node.exe"
:LAUNCH
echo 正在启动课堂直播。请在下课后关闭本窗口。
"%DANARENA_NODE%" "%~dp0relay.js" --open-host
if not errorlevel 1 exit /b 0
echo 直播中继启动失败，请查看上方提示。
pause
exit /b 1
