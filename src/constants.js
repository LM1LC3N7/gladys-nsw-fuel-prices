// -----------------------------------------------------------------------------
// The fixed values of the integration: the Fuel API of API.NSW, its quota, the
// bounds of what is read, and the keys shared with the manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * The Fuel API of API.NSW (NSW FuelCheck, NSW Government), product 22 of
 * https://api.nsw.gov.au: a free key and secret, an OAuth "client
 * credentials" token valid about 12 hours, "2500 calls / month" on the free
 * plan.
 */
export const API_BASE = 'https://api.onegov.nsw.gov.au';
export const TOKEN_PATH = '/oauth/client_credential/accesstoken';
/** All current prices: v1 New South Wales only, v2 New South Wales and Tasmania combined. */
export const PRICES_PATHS = Object.freeze({
  nsw: '/FuelPriceCheck/v1/fuel/prices',
  nsw_tas: '/FuelPriceCheck/v2/fuel/prices',
});
export const REGIONS = Object.freeze(Object.keys(PRICES_PATHS));
export const REGION_DEFAULT = 'nsw';

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-nsw-fuel-prices/${pkg.version} (+https://github.com/LM1LC3N7/gladys-nsw-fuel-prices)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * The free plan: 2 500 calls a month, every call counted (token included).
 * The integration stops by itself at MONTHLY_BUDGET (a margin for the other
 * uses of the same key it cannot see) and starts again on the first day of
 * the next month (Sydney time).
 */
export const MONTHLY_QUOTA = 2500;
export const MONTHLY_BUDGET = 2300;
/** The month of the counter is the calendar month of Sydney. */
export const TIME_ZONE = 'Australia/Sydney';

/** The read interval, in hours (config `refresh_hours`): one grouped read per hour at most. */
export const REFRESH_DEFAULT = 1;
export const REFRESH_MIN = 1;
export const REFRESH_MAX = 24;

/** A token is renewed this long before the end the API gave (never reused past it). */
export const TOKEN_MARGIN = 10 * MINUTE;
/** The token lifetime believed: 1 minute to 13 hours; unreadable: TOKEN_FALLBACK. */
export const TOKEN_MIN = MINUTE;
export const TOKEN_MAX = 13 * HOUR;
export const TOKEN_FALLBACK = HOUR;

/** One request never lasts longer (connection, answer and body). */
export const REQUEST_TIMEOUT = 60 * SECOND;
/** The token answer is small; the all-prices answer "can be over 2 MB". */
export const MAX_TOKEN_BYTES = 64 * 1024;
export const MAX_BODY_BYTES = 24 * 1024 * 1024;
/** Items read per answer: past this, the answer is refused (never a partial read). */
export const MAX_STATIONS = 20000;
export const MAX_PRICES = 200000;
/** Two requests never start closer than this (token then prices). */
export const REQUEST_GAP = 2 * SECOND;

/** Pauses after a 429 (rate limit), a 5xx or another status, doubled each time, bounded. */
export const PAUSE_429_FIRST = 30 * MINUTE;
export const PAUSE_5XX_FIRST = 15 * MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/** A price the station has not confirmed for longer is not published (unknown, never 0). */
export const PRICE_MAX_AGE = 30 * DAY;
/** The cheapest nearby only weighs prices updated within this time. */
export const NEARBY_MAX_AGE = 7 * DAY;
/** A price is believed between these bounds (cents per litre, or per kg / m³ for gas). */
export const PRICE_CENTS_MIN = 20;
export const PRICE_CENTS_MAX = 1000;
/** The prices read stay usable this long in memory (a new configuration uses them). */
export const CACHE_KEEP = 2 * HOUR;
/** Values older than this are said stale in the status. */
export const STALE_AFTER = 3 * HOUR;

/** Stations followed (one Gladys device each) and fuel types read. */
export const STATIONS_MAX = 10;
export const FUELS_MAX = 6;
export const FUELS_DEFAULT = ['E10', 'U91', 'DL'];
/** The fuel codes of FuelCheck (reference data), with their names. */
export const FUEL_NAMES = Object.freeze({
  E10: { en: 'Ethanol 94 (E10)', fr: 'Éthanol 94 (E10)' },
  U91: { en: 'Unleaded 91', fr: 'Sans plomb 91' },
  E85: { en: 'Ethanol 105 (E85)', fr: 'Éthanol 105 (E85)' },
  P95: { en: 'Premium 95', fr: 'Premium 95' },
  P98: { en: 'Premium 98', fr: 'Premium 98' },
  DL: { en: 'Diesel', fr: 'Diesel' },
  PDL: { en: 'Premium Diesel', fr: 'Diesel premium' },
  B20: { en: 'Biodiesel 20', fr: 'Biodiesel 20' },
  LPG: { en: 'LPG', fr: 'GPL' },
  CNG: { en: 'CNG/NGV', fr: 'GNV' },
  LNG: { en: 'LNG', fr: 'GNL' },
  EV: { en: 'EV charge', fr: 'Recharge électrique' },
  H2: { en: 'Hydrogen', fr: 'Hydrogène' },
});
export const FUEL_CODES = Object.freeze(Object.keys(FUEL_NAMES));
/** The states of the stations: a station of the configuration is `code` (NSW) or `TAS:code`. */
export const STATES = Object.freeze(['NSW', 'TAS']);

/** The "cheapest nearby" circle. */
export const RADIUS_DEFAULT = 5;
export const RADIUS_MIN = 1;
export const RADIUS_MAX = 50;
/** The envelope the nearby center must be in: New South Wales, the ACT and Tasmania. */
export const AREA_ENVELOPE = { minLat: -44, maxLat: -28, minLon: 140.9, maxLon: 154 };

/** The API key and secret: printable ASCII, no space; never shown, logged or kept in /data. */
export const KEY_MIN = 8;
export const KEY_MAX = 128;

/** The texts published (station of the cheapest price), in characters. */
export const TEXT_MAX = 200;

export const DEVICE_STATION = 'station';
export const DEVICE_NEARBY = 'nearby';
/** The feature keys: `price_<fuel>` on every device, `station_<fuel>` on the nearby one. */
export const priceKey = (fuel) => `price_${fuel.toLowerCase()}`;
export const stationKey = (fuel) => `station_${fuel.toLowerCase()}`;
/** The bounds of a price feature, in dollars per unit. */
export const PRICE_FEATURE_MIN = 0;
export const PRICE_FEATURE_MAX = 10;

export const ACTIONS = Object.freeze({ TEST: 'test' });

export const STATE_FILE = '/data/nsw-fuel-prices-state.json';
