@echo off
rem Double-click to start Harness Designer on Windows.
title Harness Designer
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get the LTS version from https://nodejs.org, then start again.
  pause
  exit /b 1
)
node scripts\start.mjs
if errorlevel 1 pause
