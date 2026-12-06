Executor on the VPS
===================
Angel One only accepts place, modify and cancel from the static IP registered on your API key,
so the program runs here and you look at it from your PC.

1. In the SmartAPI portal (My Apps) set this VPS's static IP on the app.
2. Copy this whole folder to the VPS, for example C:\Executor.
3. Double-click start.bat. It creates .env and opens it. Fill in:
   ANGEL_API_KEY, ANGEL_CLIENT_CODE, ANGEL_PIN and (optional) ANGEL_TOTP_SECRET. Save, run start.bat again.
4. Open http://127.0.0.1:8787 in a browser ON THE VPS (Remote Desktop). The footer should show the VPS public IP.
5. Optional, start at boot: right-click install-autostart.ps1, Run with PowerShell as Administrator.

Using it from your own PC (pick one)
  A. Remote Desktop into the VPS and use the browser there. Nothing to set up.
  B. SSH tunnel (needs the OpenSSH Server feature on the VPS):
        ssh -L 8787:127.0.0.1:8787 Administrator@YOUR_VPS_IP
     then open http://127.0.0.1:8787 on your PC. Keep the ssh window open.

Do NOT open port 8787 in the VPS firewall. The page can place real orders and has no password;
it listens on the VPS's own localhost only (BIND=127.0.0.1:8787).
Logs: close the window or run Executor.exe from a terminal to see messages.

Updating to a new version
  1. Copy the new package folder from the PC to the VPS anywhere, for example C:\Executor-new.
  2. In the installed folder, drag C:\Executor-new onto update.bat (or run it and paste the path).
     It stops Executor, replaces Executor.exe and the page, keeps .env and data, and starts it again.
  3. Reload the page with Ctrl+F5.
