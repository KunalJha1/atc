@echo off
rem Starts Codex with the app's hooks (src/codex.js), for the Command Prompt.
for %%c in (agents exec e review login logout mcp plugin mcp-server app-server remote-control app completion update doctor sandbox debug apply a queue archive delete migrate-rollouts unarchive cloud exec-server features help --help -h --version -V) do if /i "%~1"=="%%c" (call codex %* & exit /b)
call codex --help 2>nul | findstr /c:"bypass-hook-trust" >nul || (call codex %* & exit /b)
call codex --enable hooks --dangerously-bypass-hook-trust -c "hooks.SessionStart=[{hooks=[{type='command',command='cmux hooks codex start',timeout=10}]}]" -c "hooks.UserPromptSubmit=[{hooks=[{type='command',command='cmux hooks codex prompt',timeout=10}]}]" -c "hooks.PermissionRequest=[{hooks=[{type='command',command='cmux hooks codex permission',timeout=10}]}]" -c "hooks.Stop=[{hooks=[{type='command',command='cmux hooks codex stop',timeout=10}]}]" %*
set code=%errorlevel%
call cmux hooks codex end <nul
exit /b %code%
