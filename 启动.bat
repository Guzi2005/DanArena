@echo off
chcp 65001 >nul
title 纸上剧场 · ANTI-DAN
cd /d "%~dp0"
set URL=http://127.0.0.1:8848/src/index.html

echo.
echo   ============================================
echo     纸 上 剧 场  ·  ANTI-DAN 换装间
echo     Anti-DAN Roleplay Prompt 实训工具
echo   ============================================
echo.

rem ══ ① 服务已经在跑？直接开浏览器，什么都别起 ══
rem    早先这脚本是「先 start 开浏览器、再起服务」，第一次点必撞
rem    ERR_CONNECTION_REFUSED——浏览器比服务快好几秒。顺序反过来。
call :PING
if "%OK%"=="1" goto OPEN

rem ══ ② 没服务就起一个 ══
rem    优先用项目自带的 serve.js（node 起，MIME 正确且带 no-store）。
rem    node 找不到时退回 python -m http.server（根目录同样是项目根，
rem    所以 URL 里的 /src/index.html 照样对）。
echo   正在启动本地服务器...
set NODE=
where node >nul 2>nul && set NODE=node
if not defined NODE if exist "D:\NodeJS\node.exe" set NODE="D:\NodeJS\node.exe"
if not defined NODE if exist "C:\Program Files\nodejs\node.exe" set NODE="C:\Program Files\nodejs\node.exe"

if defined NODE (
  start "AntiDAN-Serve" /B %NODE% serve.js
) else (
  echo   没找到 node，改用 python 起静态服务...
  start "AntiDAN-Serve" /B python -m http.server 8848 --bind 127.0.0.1
)

rem ══ ③ 等服务真的响应了再开浏览器（最多等 15 秒） ══
for /L %%i in (1,1,15) do (
  timeout /t 1 >nul
  call :PING
  if "%OK%"=="1" goto OPEN
)

echo.
echo   服务没能起来。可能的原因：
echo     · 8848 端口被别的程序占了
echo     · 机器上既没有 node 也没有 python
echo.
echo   可以手动试一下浏览器打开：%URL%
echo.
pause
goto :eof

:OPEN
echo   服务已就绪，正在打开浏览器...
start "" "%URL%"
echo.
echo   如果浏览器没反应，手动打开：%URL%
echo   （服务在后台运行，要停掉就在任务管理器里结束对应的 node.exe / python.exe）
timeout /t 4 >nul
goto :eof

:PING
set OK=0
curl -s -o nul -f --max-time 2 "%URL%" >nul 2>nul
if not errorlevel 1 set OK=1
goto :eof
