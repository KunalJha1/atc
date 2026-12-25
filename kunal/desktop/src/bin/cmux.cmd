@echo off
setlocal
set ELECTRON_RUN_AS_NODE=1
"%ATC_APP%" "%ATC_CLI%" %*
exit /b %errorlevel%
