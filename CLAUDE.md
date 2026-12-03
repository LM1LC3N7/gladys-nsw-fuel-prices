# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM, no build step) that runs in its own
sandboxed Docker container and talks to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js), its only runtime
dependency. It reads NSW FuelCheck prices with the Fuel API of API.NSW (read-only, cloud, free key and secret,
2 500 calls a month).

## Commands

```bash
npm install
npm test                                  # node --test --test-timeout=60000
node --test test/app.test.js              # one file
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
node scripts/mutants.mjs [3,7]            # mutation check of the guards (one at a time)
```

## Architecture

```
index.js           SDK wiring only: handlers registered before connect()
src/app.js         rounds, quota counter, token, pauses, refusal, publication, status
src/fuelapi.js     the requests and the strict reading of the answers (never retries nor waits)
src/config.js      the configuration read strictly (errors named, values never echoed)
src/devices.js     station devices and the "cheapest nearby" device
src/i18n.js        every text, English and French
src/store.js       /data (one JSON file, saves queued, unreadable never overwritten)
test/              node --test, virtual clock, scripted Fuel API, SDK fake Gladys
```

## Rules

- **The quota is the first constraint**: one grouped call per round, never sooner than the interval (1 h at least),
  every call counted in /data before it leaves, budget 2 300 a month. Any new call path goes through
  `FuelPricesApp.request()`.
- **Secrets**: the key, the secret and the token never reach a log, the status, /data or an error message.
- **Unknown stays unknown**: a price absurd, too old or without a time is never published, never as 0.
- **External ids are forever**: `station:<state>-<code>`, `nearby:1`, feature keys `price_<fuel>`, `station_<fuel>`.
- **Versions belong to the Release workflow**; `test/manifest.test.js` checks they agree (never a fixed version).
- **Changelog**: every user-visible change adds a line under `## [Unreleased]`.
- **User-facing text** is bilingual (English and French), docs/en.md and docs/fr.md kept in sync.
- **Style**: Prettier formats, ESLint catches mistakes. Comments explain why, in English. Tests never touch the
  network.
