# TODO

## Before announcing

- [ ] Get a free API.NSW key and secret (Fuel API, free plan) and check the module against the real API: the token
      answer (`access_token`, `expires_in` as a string or a number), the refusal of bad credentials (assumed: 401 or
      400 with `invalid_client`), the refusal of a bad token on the prices (assumed: 401), the field names of the
      all-prices answer in v1 and v2 (`state` present in v2?), the `lastupdated` format, the size of the answer, and
      whether the token call counts in the 2 500 calls (assumed: yes).
- [ ] Check whether the v2 all-prices endpoint needs a `states` parameter (not documented publicly; assumed: none,
      NSW and Tasmania combined).
- [ ] Install it on a real Gladys 5.3+: device creation, prices in the dashboard (currency feature, dollar unit).
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store (after the first release).
- [ ] Store keywords kept out of the manifest: NSW, FuelCheck, fuel prices, petrol, diesel, E10, Tasmania, Sydney,
      carburant, essence.

## Decisions

- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (`ghcr.io/lm1lc3n7/gladys-nsw-fuel-prices:0.1.0`).
- **SDK `^0.16.1`**, the latest published (checked on the npm registry on 2026-12-03).
- **Name and attribution**: the API.NSW terms and the product page state no name rule nor attribution wording; the
  FuelCheck datasets of the NSW portals are under Creative Commons Attribution licences. Store name "NSW Fuel Prices
  (unofficial)", source credited ("Source: NSW FuelCheck, NSW Government ... via the Fuel API of API.NSW") with "not
  affiliated with nor endorsed by the NSW Government" in the configuration, docs and README. No logo.
- **No reference code**: written from https://api.nsw.gov.au/Product/Index/22 and its code samples; the MIT clients
  nsw-fuel-api-client and MMM-Fuel were read only for the field names (headers `apikey`, `transactionid`,
  `requesttimestamp` in UTC `dd/MM/yyyy hh:mm:ss AM`; prices in cents; `lastupdated` `dd/MM/yyyy HH:mm:ss`).
- **Quota**: one all-prices call per round (1 hour at least), whatever the number of stations; per-station or nearby
  calls were not used (one call per station or fuel type would spend the quota). Token kept in memory only (never
  in /data), renewed 10 min before its end; a restart asks a new one. Every call counted in /data BEFORE it leaves,
  per Sydney calendar month; budget 2 300 (margin of 200 for other uses of the key). A clock gone back never resets
  the count; an unreadable count is taken as half the budget spent in the current month.
- **Rounds**: never sooner than the interval: the time of the last prices call in /data before the call; unreadable,
  unwritable or future /data: the first read waits one interval after the start. A new configuration publishes from
  the prices read within 2 h (memory), without a call; another region waits for the next read.
- **Refusal** = `invalid_client` on a 401/400 of the token endpoint. A 401/403/400 without it is an unexpected answer
  (paused). A 401 on the prices with a kept token: one new token and one more try in the same round; with a token
  just given: a pause, never a refusal. /data keeps two 8-bit salted fingerprints of the key and secret (labels a and
  b, both must match after a restart); in the process the full fingerprint decides, so new credentials are always
  tried: the token at once (one call, as the test button), the prices only when due. The time of the attempt is
  written in /data before the token call too, so a failing token call never repeats faster than the interval across
  restarts.
- **Pauses**: 429 30 min, 5xx and other statuses 15 min, doubled, at most 6 h, Retry-After respected, kept in /data.
- **Values**: cents within 20 to 1 000 (else unknown); dollars per litre published; a price older than 30 days or
  without a time is not published. Cheapest nearby: prices within 7 days, tie to the nearest. A value is published
  when its source time or value changed (marks in /data), never with `created_at`.
- **Ids**: `station:<state>-<code>` (`nsw-1234`, `tas-77`) and `nearby:1`, fixed. Names from FuelCheck once read
  (republished in Discovery, the core keeps the name of a created device).
- **Mutants**: `scripts/mutants.json` (38), all killed on 2026-12-03 (`node scripts/mutants.mjs`).
- **No widget, no scene trigger, no `location: true`** in 0.1.0 (the circle center is typed by the user).

## Next patch

- Review r1 minors (`_lots/lot26/reviews/nsw-fuel-prices-r1.md`): header of `src/store.js` copied from another module; status says "next read in 1 h" when the budget is spent until next month; an unreadable /data restarts the count from 0 (should be a low fallback budget); a config saved during the first read loses it and delays prices by one interval; prices followed up to 30 days (7 for "around"): keep or align.
