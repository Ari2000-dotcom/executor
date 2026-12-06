## What and why

## Checks
- [ ] `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test` pass
- [ ] `npm run build` passes in `web/`
- [ ] Changes to order validation, slicing, stop loss logic or the checker come with a test
- [ ] Anything that calls order APIs goes through `Angel::place/modify/cancel` (rate gate and budget)
- [ ] No secrets, personal data or real account details in code, tests or screenshots
- [ ] `CHANGELOG.md` updated
