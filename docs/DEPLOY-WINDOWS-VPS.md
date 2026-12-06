# Deploying on a Windows VPS

## Why

Angel One accepts place, modify and cancel only from the **static IP** registered on the API key. Run Executor on a machine
with that IP. The page is opened from your own computer through a tunnel; the orders leave from the VPS.

## Build the package (on your development machine)

```powershell
powershell -File scripts/make-package.ps1            # creates dist-vps\
powershell -File scripts/make-package.ps1 -Out D:\Executor-VPS
```

The package contains `Executor.exe` (statically linked, needs nothing installed), the built `web\dist`, `.env.example`,
`start.bat`, `update.bat` and `install-autostart.ps1`.

## First install

1. SmartAPI portal, My Apps: set the VPS's static IP on the app.
2. Copy the package to the VPS, for example `C:\Executor`.
3. Run `start.bat`. It creates `.env` and opens it: fill in the key, client code, PIN and optionally the TOTP secret.
4. Run `start.bat` again, open `http://127.0.0.1:8787` **on the VPS**. The footer shows the public IP: it must match step 1.
5. Optional: run `install-autostart.ps1` as Administrator to start at boot (a scheduled task that restarts on failure).

## Using it from your PC

- **Remote Desktop** to the VPS and use its browser. Nothing to set up.
- **SSH tunnel** (OpenSSH Server on the VPS): `ssh -L 8787:127.0.0.1:8787 Administrator@YOUR_VPS_IP`, then open
  `http://127.0.0.1:8787` locally.

Do **not** open port 8787 in the firewall. The page has no password.

## Updating

Copy the new package to the VPS (any folder) and drag that folder onto `update.bat` in the installed folder. It stops
Executor, replaces `Executor.exe` and `web\dist`, keeps `.env` and `data\`, and starts it again. Then press Ctrl+F5.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| Orders refused with an IP message | The footer IP differs from the one registered on the API key |
| "Prices live" never turns green | Market data WebSocket refused the token; the server retries with and without the `Bearer` prefix |
| "Order limit reached" | 500 order requests a minute or 1000 an hour (place, modify, cancel together) |
| Session ended | Angel One sessions end at midnight; save the TOTP secret for automatic login |
