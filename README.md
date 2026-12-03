# NSW Fuel Prices (unofficial)

Fuel prices of New South Wales (and Tasmania) in Gladys: the prices of the stations you follow, and the cheapest
price of each fuel type around a point. Read from **NSW FuelCheck** with the Fuel API of API.NSW.

> Source: NSW FuelCheck, NSW Government (Department of Customer Service), via the Fuel API of API.NSW. This
> integration is not affiliated with nor endorsed by the NSW Government. Prices are as the stations report them:
> check the price at the pump.

This integration was never tested with a real key: it follows the API.NSW documentation, and its tests play a
scripted Fuel API.

## What you need

A free API.NSW account: sign up on https://api.nsw.gov.au, create an app, subscribe it to the **Fuel API** (free
plan) and copy its **API key** and **API secret**. Both are kept by Gladys in its database, never shown again, and sent
only to api.onegov.nsw.gov.au.

Station codes: find a station on https://www.fuelcheck.nsw.gov.au; its code is the FuelCheck station code. A
Tasmanian station is written `TAS:code` and needs the "New South Wales and Tasmania" region.

## Configuration

| Field               | Meaning                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------- |
| API key, API secret | Of your API.NSW app subscribed to the Fuel API (required).                                     |
| Region              | New South Wales only (default), or New South Wales and Tasmania.                               |
| Fuel types          | FuelCheck codes, 6 at most: E10, U91, P95, P98, DL, PDL, E85, B20, LPG... Empty: E10, U91, DL. |
| Stations followed   | Station codes, 10 at most; each becomes a device with one price per fuel type.                 |
| Read interval       | 1 to 24 hours (1 by default).                                                                  |
| Cheapest nearby     | Latitude, longitude and radius (1 to 50 km, 5 by default) of a circle; optional.               |

## Devices

- **One device per station followed** (named after FuelCheck once read): one price per fuel type, in Australian
  dollars per litre (1.899 for 189.9 c/L). A price older than 30 days, absurd or without a time is not published:
  unknown, never 0.
- **Cheapest fuel nearby** (when a circle is set): for each fuel type, the lowest price updated within 7 days inside
  the circle, and the station that has it (brand, name, address, distance). On a tie, the nearest station.

A value is published when the station changed its price or confirmed it again (new FuelCheck time).

## Quota: 2 500 calls a month

The free plan allows 2 500 calls a month, the token call included. The integration:

- reads **all prices in one call** per interval, whatever the number of stations, once per
  hour at most (one more try in the same round only when a token kept from before is refused); the token (about 12 hours) is reused, so about 800 calls a month at 1 hour;
- counts its calls in `/data`, per Sydney calendar month, before each call leaves, and **stops at 2 300** until the
  first day of the next month (a margin for other uses of the same key, which it cannot see);
- never reads sooner (while `/data` can be written; the status says otherwise) after a restart, a reconnection, a saved configuration (the prices read within 2 hours are used
  again without a call) or a press on the test button;
- pauses every call after a 429 (Retry-After respected), a 5xx or another unexpected answer: 15 or 30 minutes,
  doubled each time, at most 6 hours.

## Refused key

When API.NSW refuses the key or secret (`invalid_client` at the token), nothing more is sent: the status says so and
the integration waits for new credentials, or for a press on **Show the last read / try the key again** (one try per
press). A token refused on the prices call is not a refusal of the key: one new token and one more try, then a pause.

## Status and test button

The status gives the time of the last read, the stations not found or without a current price, the calls counted
this month and the next read. The test button shows the same; it calls the API only to try refused credentials.

## Privacy

The key, the secret and the token never appear in logs, the status or `/data`. The center of the circle is never
logged. `/data` keeps the time of the last read, the call count, a pause, the station names and what was published;
a refused key is kept as two 8-bit salted fingerprints only.

## Development

```bash
npm install
npm test               # node --test --test-timeout=60000 (virtual clock, scripted Fuel API)
npm run lint
npm run format:check
node scripts/cover.mjs cover.png        # regenerates the store cover
node scripts/mutants.mjs                # mutation check of the guards (slow, one at a time)
```

Structure: `index.js` (SDK wiring), `src/app.js` (pace, quota, token, pauses, publication, status),
`src/fuelapi.js` (requests and strict reading of the answers), `src/config.js`, `src/devices.js`, `src/i18n.js`,
`src/store.js` (`/data`). Releases go through the Release workflow (see `CLAUDE.md`).

## License

Apache-2.0. See `THIRD_PARTY_NOTICES.md` for the source of the data.
