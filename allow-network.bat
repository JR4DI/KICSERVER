@echo off
:: Run this ONCE as Administrator (right-click -> Run as administrator).
:: Lets other PCs on the same local network open the GFX server on port 5000.
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Please right-click this file and choose "Run as administrator".
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="GFX Server 5000" >nul 2>&1
netsh advfirewall firewall add rule name="GFX Server 5000" dir=in action=allow protocol=TCP localport=5000 profile=private,public,domain remoteip=localsubnet
echo.
echo Done. On another PC use http://THIS-PC-IP:5000/  -  the server window shows the address.
pause
