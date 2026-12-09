@echo off
setlocal
set "CC_ROUTER_ENTRY=gpt"
node "%~dp0cc-router.js" %*
exit /b %ERRORLEVEL%
