@echo off
:: Run this ONCE as Administrator (right-click -> Run as administrator).
:: Lets other PCs on the same local network open the GFX server on port 3000.
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="GFX Server 3000" >nul 2>&1
netsh advfirewall firewall add rule name="GFX Server 3000" dir=in action=allow protocol=TCP localport=3000 profile=private,public,domain remoteip=localsubnet
echo.
echo Done. On another PC in the same network open:  http://10.88.120.139:3000/
pause
