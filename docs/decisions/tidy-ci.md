# Tidy-up: quick fixes, tests and CI — 2026-11-29

| # | Decision | Why |
|---|---|---|
| TCI-01 | **`pnpm check` fits a 16 GB laptop by default**: `pnpm typecheck` checks two packages at a time unless `TYPECHECK_JOBS` says otherwise (big machines raise it). This replaces public-copy.md PUB-20's “everywhere else they run as before” for the type check; public CI keeps running the parts one after another. | All packages at once peaked near 17 GB, so the documented command failed on an ordinary laptop. Two at a time is what public CI measured to fit 16 GB. |
