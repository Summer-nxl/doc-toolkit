@echo off
chcp 65001 >nul
title Watermark Tool - Local Server
cd /d "%~dp0"

rem Find Node.js: PATH first, then the usual install folders
set "NODE_EXE="
for %%i in (node.exe) do if not "%%~$PATH:i"=="" set "NODE_EXE=%%~$PATH:i"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not exist "%NODE_EXE%" (
  echo.
  echo   Node.js not found.
  echo   Please install Node.js from https://nodejs.org/ and run this file again.
  echo   You can still open index.html directly, but folder picking
  echo   and PDF page preview will be limited.
  echo.
  pause
  exit /b 1
)

"%NODE_EXE%" server.js

echo.
echo   Server stopped.
pause
