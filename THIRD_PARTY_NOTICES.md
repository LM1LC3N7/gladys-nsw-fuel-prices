# Third-party notices

## NSW FuelCheck: NSW Government, through API.NSW

The integration reads, at run time and with the user's own API key and secret, the Fuel API of API.NSW
(https://api.nsw.gov.au/Product/Index/22, NSW FuelCheck, Department of Customer Service, NSW Government): the OAuth
token endpoint and the "all current prices" endpoints (`/FuelPriceCheck/v1/fuel/prices` for New South Wales,
`/FuelPriceCheck/v2/fuel/prices` for New South Wales and Tasmania). The API.NSW terms (https://api.nsw.gov.au/Home/Terms,
read on 2026-12-03) leave the use of the data to the conditions of each API; the product page states no licence nor
attribution wording, and the FuelCheck datasets of the NSW open data portals are published under Creative Commons
Attribution licences. The integration credits the source in its configuration screen, its documentation and this
file:

> Source: NSW FuelCheck, NSW Government (Department of Customer Service), via the Fuel API of API.NSW.

The integration is not affiliated with nor endorsed by the NSW Government, API.NSW or FuelCheck; no logo is used.
Prices are shown as the stations report them, kept for the stations followed and the cheapest within a circle.

No code of API.NSW or of a FuelCheck client is used: the client is written from the API.NSW product page and its code
samples; the published MIT clients (nsw-fuel-api-client, MMM-Fuel) were only read to confirm the field names.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.
