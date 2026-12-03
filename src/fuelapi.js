// -----------------------------------------------------------------------------
// The Fuel API of API.NSW (NSW FuelCheck): the OAuth token, then one GET of
// all current prices (v1: New South Wales; v2: New South Wales and Tasmania
// combined), read with an honest User-Agent, an explicit JSON Accept, a
// bounded time and a bounded body (cut before it is read in full), then each
// station and price read strictly into a small object. Nothing here retries,
// waits or keeps state: the app paces the calls, counts them and decides.
//
// As documented on https://api.nsw.gov.au/Product/Index/22 and its code
// samples (read 2026-12-03):
//   - token: GET /oauth/client_credential/accesstoken?grant_type=client_credentials
//     with `Authorization: Basic base64(key:secret)`; the answer holds
//     `access_token` and `expires_in` (seconds; "approximately 12 hours");
//   - prices: GET /FuelPriceCheck/v1|v2/fuel/prices with `Authorization:
//     Bearer <token>`, `apikey`, `transactionid` (unique per call) and
//     `requesttimestamp` (UTC, `dd/MM/yyyy hh:mm:ss AM`); the answer holds
//     `stations` (`code`, `brand`, `name`, `address`, `location.latitude`,
//     `location.longitude`, `state` in v2) and `prices` (`stationcode`,
//     `fueltype`, `price` in cents per litre, `lastupdated` as
//     `dd/MM/yyyy HH:mm:ss` local time, `state` in v2).
// The API refuses a call without a valid token with `TokenValidationError`
// (seen live from the VM, 2026-12-02). No key was available: the field names
// above come from the documentation and the published clients, and the tests
// play them.
//
// The key, the secret and the token never reach a log, the status or /data.
// -----------------------------------------------------------------------------

import { randomUUID } from 'node:crypto';
import { stationId } from './config.js';
import {
  API_BASE,
  MAX_BODY_BYTES,
  MAX_PRICES,
  MAX_STATIONS,
  MAX_TOKEN_BYTES,
  PRICE_CENTS_MAX,
  PRICE_CENTS_MIN,
  PRICES_PATHS,
  REQUEST_TIMEOUT,
  SECOND,
  STATES,
  TIME_ZONE,
  TOKEN_FALLBACK,
  TOKEN_MAX,
  TOKEN_MIN,
  TOKEN_PATH,
  USER_AGENT,
} from './constants.js';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const NAME_MAX = 120;
const REFUSAL_BODY_MAX = 4096;
/** The earliest and latest price time believed. */
const TIME_MIN = Date.UTC(2015, 0, 1);
const TIME_MAX = Date.UTC(2100, 0, 1);

/**
 * One GET. Resolves `{ ok: true, json, serverDate }` or `{ ok: false, kind,
 * status?, retryAfter?, serverDate, body? }`, `kind` among `network`,
 * `timeout`, `auth` (401), `rate` (429), `server` (5xx), `http` (other
 * status), `format`, `too_big`. Never throws; never says the headers.
 */
export async function getJson(
  url,
  headers,
  { fetchImpl = fetch, timers = globalThis, signal, maxBytes = MAX_BODY_BYTES } = {},
) {
  const controller = new AbortController();
  // A stop of the app cuts the request at once.
  if (signal?.aborted) controller.abort();
  signal?.addEventListener?.('abort', () => controller.abort(), { once: true });
  let timedOut = false;
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  try {
    const status = response.status;
    if (status === 429 || status >= 500) {
      return {
        ok: false,
        kind: status === 429 ? 'rate' : 'server',
        status,
        retryAfter: readRetryAfter(response.headers.get('retry-after'), serverDate),
        serverDate,
      };
    }
    if (status !== 200) {
      // A refusal is told by a small JSON body: read it, bounded.
      const text = await readBounded(response, REFUSAL_BODY_MAX).catch(() => null);
      return {
        ok: false,
        kind: status === 401 ? 'auth' : 'http',
        status,
        body: text === null ? null : parseJson(text),
        serverDate,
      };
    }
    const type = response.headers.get('content-type') ?? '';
    if (!/\bjson\b/i.test(type)) return { ok: false, kind: 'format', status, serverDate };
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, kind: 'too_big', status, serverDate };
    }
    const text = await readBounded(response, maxBytes);
    if (text === null) return { ok: false, kind: 'too_big', status, serverDate };
    const json = parseJson(text);
    if (json === undefined) return { ok: false, kind: 'format', status, serverDate };
    return { ok: true, json, serverDate };
  } catch {
    return { ok: false, kind: timedOut ? 'timeout' : 'network', serverDate };
  } finally {
    timers.clearTimeout(timer);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** The token request: URL and headers (the Basic header carries the key and secret). */
export function tokenRequest(key, secret, base = API_BASE) {
  return {
    url: `${base}${TOKEN_PATH}?grant_type=client_credentials`,
    headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` },
    maxBytes: MAX_TOKEN_BYTES,
  };
}

/** The all-prices request of a region. */
export function pricesRequest(region, key, token, at, base = API_BASE) {
  return {
    url: `${base}${PRICES_PATHS[region]}`,
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: key,
      transactionid: randomUUID(),
      requesttimestamp: requestTimestamp(at),
      'Content-Type': 'application/json; charset=utf-8',
    },
    maxBytes: MAX_BODY_BYTES,
  };
}

/** `requesttimestamp`: the UTC time as `dd/MM/yyyy hh:mm:ss AM`. */
export function requestTimestamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  const h = d.getUTCHours();
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(h % 12 || 12)}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Whether a failed token answer refuses the credentials: a 401, or a 400
 * whose body says `invalid_client` (the OAuth error, as `error` or as the
 * `ErrorCode` of API.NSW). Anything else (403, 404, a 400 without it, a 5xx,
 * an unreadable body) is an unexpected answer, never a refusal.
 */
export function isCredentialRefusal(answer) {
  if (answer.ok) return false;
  if (answer.status !== 401 && answer.status !== 400) return false;
  const body = answer.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const code = [body.error, body.ErrorCode, body.errorCode].find((v) => typeof v === 'string');
  return typeof code === 'string' && /^invalid_client$/i.test(code.trim());
}

/**
 * The token answer: `{ token, lifetime }` (ms, bounded; unreadable: 1 h, so
 * a token is never kept longer than believed), or `null` without a token.
 */
export function readToken(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const token = json.access_token;
  if (typeof token !== 'string' || !/^[\x21-\x7e]{8,4096}$/.test(token)) return null;
  const raw = json.expires_in;
  const seconds =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d{1,7}$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  let lifetime = Number.isInteger(seconds) ? seconds * SECOND : TOKEN_FALLBACK;
  if (!(lifetime >= TOKEN_MIN)) lifetime = TOKEN_FALLBACK;
  return { token, lifetime: Math.min(lifetime, TOKEN_MAX) };
}

const text = (value) =>
  typeof value === 'string' ? value.replace(CONTROL, ' ').trim().slice(0, NAME_MAX) : '';

/** A station or price code: a string or an integer, kept as a short string. */
function readCode(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^[0-9A-Za-z-]{1,24}$/.test(value.trim())) return value.trim();
  return null;
}

/** The state of an item: the one given (NSW, TAS), NSW when absent (v1); `null` otherwise. */
function readState(value) {
  if (value === undefined || value === null || value === '') return 'NSW';
  if (typeof value !== 'string') return null;
  const state = value.trim().toUpperCase();
  return STATES.includes(state) ? state : null;
}

function readCoordinate(value, min, max) {
  const n =
    typeof value === 'string' && /^-?\d{1,3}(\.\d{1,12})?$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : null;
}

/**
 * The all-prices answer read strictly: `{ stations: Map(id -> station),
 * prices: Map(id -> Map(fuel -> { cents, updatedAt })), skipped }`, or `null`
 * when it is not the documented shape (or holds more than the bounds).
 */
export function readAllPrices(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (!Array.isArray(json.stations) || !Array.isArray(json.prices)) return null;
  if (json.stations.length > MAX_STATIONS || json.prices.length > MAX_PRICES) return null;
  // Maps, never plain objects: a code "__proto__" is a code like any other.
  const stations = new Map();
  const prices = new Map();
  let skipped = 0;
  for (const item of json.stations) {
    if (!item || typeof item !== 'object') {
      skipped += 1;
      continue;
    }
    const code = readCode(item.code);
    const state = readState(item.state);
    if (code === null || state === null) {
      skipped += 1;
      continue;
    }
    const location = item.location && typeof item.location === 'object' ? item.location : {};
    stations.set(stationId(state, code), {
      state,
      code,
      name: text(item.name),
      brand: text(item.brand),
      address: text(item.address),
      latitude: readCoordinate(location.latitude, -90, 90),
      longitude: readCoordinate(location.longitude, -180, 180),
    });
  }
  for (const item of json.prices) {
    if (!item || typeof item !== 'object') {
      skipped += 1;
      continue;
    }
    const code = readCode(item.stationcode);
    const state = readState(item.state);
    const fuel = typeof item.fueltype === 'string' ? item.fueltype.trim().toUpperCase() : '';
    const cents = readCents(item.price);
    const updatedAt = readLocalTime(item.lastupdated);
    if (code === null || state === null || !/^[A-Z0-9]{1,6}$/.test(fuel)) {
      skipped += 1;
      continue;
    }
    // A price that cannot be believed, or without a time, is unknown: left out.
    if (cents === null || updatedAt === null) {
      skipped += 1;
      continue;
    }
    const id = stationId(state, code);
    let fuels = prices.get(id);
    if (!fuels) {
      fuels = new Map();
      prices.set(id, fuels);
    }
    const before = fuels.get(fuel);
    if (!before || before.updatedAt < updatedAt) fuels.set(fuel, { cents, updatedAt });
  }
  return { stations, prices, skipped };
}

/** A price in cents per litre: a number (or a plain decimal string) within the bounds. */
export function readCents(value) {
  const n =
    typeof value === 'string' && /^\d{1,4}(\.\d{1,3})?$/.test(value.trim())
      ? Number(value.trim())
      : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return n >= PRICE_CENTS_MIN && n <= PRICE_CENTS_MAX ? n : null;
}

const zoneFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** The offset of Sydney time at `ms` (ms to add to UTC). */
function zoneOffset(ms) {
  const parts = Object.fromEntries(zoneFormat.formatToParts(ms).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** A wall time of Sydney (fields) in ms; the earlier one in the repeated hour of autumn. */
export function sydneyTime(year, month, day, hour, minute, second) {
  const local = Date.UTC(year, month - 1, day, hour, minute, second);
  // Sydney is UTC+10 (standard) or UTC+11 (daylight saving): the instants
  // that show this wall time, the earlier one when both do (autumn).
  const valid = [11, 10]
    .map((h) => local - h * 3600 * 1000)
    .filter((ms) => zoneOffset(ms) === local - ms);
  // A wall time skipped in spring (02:xx): read as standard time (one hour on).
  return valid.length > 0 ? valid[0] : local - 10 * 3600 * 1000;
}

/**
 * `lastupdated` (`dd/MM/yyyy HH:mm:ss`, or `yyyy-MM-dd HH:mm:ss`, wall time of
 * New South Wales; Tasmania keeps the same time and daylight saving) in ms, or
 * `null` (absent, another format, impossible date, implausible year).
 */
export function readLocalTime(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  let m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(v);
  let fields;
  if (m) fields = [m[3], m[2], m[1], m[4], m[5], m[6]].map(Number);
  else {
    m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(v);
    if (!m) return null;
    fields = m.slice(1, 7).map(Number);
  }
  const [y, mo, d, h, mi, s] = fields;
  const check = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d ||
    h > 23 ||
    mi > 59 ||
    s > 59
  ) {
    return null;
  }
  const ms = sydneyTime(y, mo, d, h, mi, s);
  return ms >= TIME_MIN && ms < TIME_MAX ? ms : null;
}

/** The Sydney calendar month of a time, `YYYY-MM` (the month of the call counter). */
export function sydneyMonth(ms) {
  const parts = Object.fromEntries(zoneFormat.formatToParts(ms).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}`;
}

/** The first instant of the next Sydney month after `ms`. */
export function nextSydneyMonth(ms) {
  const [y, m] = sydneyMonth(ms).split('-').map(Number);
  return m === 12 ? sydneyTime(y + 1, 1, 1, 0, 0, 0) : sydneyTime(y, m + 1, 1, 0, 0, 0);
}

/** An HTTP date (`Fri, 27 Nov 2026 11:16:45 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (/^\d{1,6}$/.test(v)) return Number(v) * 1000;
  const at = readHttpDate(v);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}
