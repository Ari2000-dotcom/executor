# Contributing

## Setup

Rust (stable), Node 20+. `cd web && npm ci` once, then the commands in the README.

## Before you open a pull request

```powershell
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
cd web; npm run build
```

CI runs the same checks on every push and pull request.

## Conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/), for example `feat(server): split exits to the freeze quantity`.
- **Logic goes in testable functions.** Money-affecting rules (order validation, slicing, stop loss trimming, the risk checker)
  are pure functions with unit tests. Add a test with every change to them.
- **Errors are for traders, not programmers.** Every user-facing failure needs a title, what happened, and what to do. See `src/errors.rs`.
- **Rate limits are part of correctness.** Anything that calls order APIs must go through `Angel::place/modify/cancel`
  so the per-second gate and the minute/hour budget apply.
- **No secrets in code, tests, fixtures or screenshots.**
- **Frontend:** follow `web/DESIGN.md`. Demo data lives only in `web/src/demo.ts` and is dev-only.

## Roadmap ideas

- Split `src/main.rs` (routes, order flow, stop loss watcher) into modules.
- Integration tests against a recorded Angel One mock.
- Persist the stop loss watcher so it survives a restart.
