# Security

## What is sensitive

Your API key, PIN and TOTP secret give full control of a trading account. They live only in a local `.env` file, which is
git-ignored. **Never commit `.env`.** `.env.example` has empty values on purpose.

## Design choices

- The server listens on `127.0.0.1` by default. The page has **no password** and can place real orders, so do not expose
  the port to a network. To reach it from another computer use an SSH tunnel or Remote Desktop.
- No credentials are written to disk by the app, and none are sent anywhere except Angel One. The instrument list is the
  only file cached (`data/`).
- Login tokens are held in memory only.
- Every order is reviewed before sending, and an identical order within 10 seconds is refused unless confirmed.

## If a secret leaks

1. In the SmartAPI portal regenerate the API key and the TOTP secret.
2. Change your trading PIN in the Angel One app.
3. Update `.env` on the machine that runs Executor.

## Reporting a vulnerability

Please open a private security advisory on GitHub (Security tab, "Report a vulnerability") rather than a public issue.
