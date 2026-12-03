// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted Fuel API and a virtual
// clock (gladys-testkit `testClock`: each clock read moves 1 µs, timers fire
// only through `advance`). The API answers through a `world(url, api, call)`
// function: a JSON body (200), a Response, 'timeout' (never answers),
// 'network' (refused), or a promise of one of them (a slow answer).
//
// No real key exists for the tests (none is published): the answers follow
// the documented shape (stations, prices, `lastupdated` in Sydney time).
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { FuelPricesApp } from '../../src/app.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { createMemoryStore } from '../../src/store.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'nsw-fuel-prices';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** 2026-12-03 10:00 in Sydney (AEDT, UTC+11). */
export const START = Date.UTC(2026, 11, 2, 23, 0, 0);

/** Test credentials and token: never real ones. */
export const KEY = 'TESTKEY0123456789abcdef';
export const SECRET = 'TESTSECRETfedcba9876';
export const TOKEN = 'TESTTOKEN-a1b2c3d4e5f6';

export const BASE = {
  api_key: KEY,
  api_secret: SECRET,
  stations: '1001, 1002',
  fuel_types: 'E10, U91',
};
export const NEARBY = {
  ...BASE,
  nearby_latitude: -33.8688,
  nearby_longitude: 151.2093,
  nearby_radius_km: 5,
};

export const F = (device, key) => `ext:${SELECTOR}:${device}:${key}`;

/** `dd/MM/yyyy HH:mm:ss` in Sydney time, `ms` being UTC (AEDT in December: +11 h). */
export function sydney(ms) {
  const d = new Date(ms + 11 * HOUR);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export function station(code, over = {}) {
  return {
    brandid: '1-ABC',
    stationid: `1-${code}`,
    brand: 'Brand',
    code,
    name: `Station ${code}`,
    address: `${code} George St, Sydney NSW 2000`,
    location: { latitude: -33.87, longitude: 151.21 },
    ...over,
  };
}

export function price(code, fueltype, cents, over = {}) {
  return {
    stationcode: code,
    fueltype,
    price: cents,
    lastupdated: sydney(START - HOUR),
    ...over,
  };
}

/** The default answer: two stations near Sydney, one far away. */
export function allPrices() {
  return {
    stations: [
      station(1001),
      station(1002, { location: { latitude: -33.88, longitude: 151.2 } }),
      station(2000, { name: 'Far', location: { latitude: -32.9, longitude: 151.7 } }),
    ],
    prices: [
      price(1001, 'E10', 189.9),
      price(1001, 'U91', 195.9),
      price(1002, 'E10', 185.5),
      price(1002, 'U91', 199.9),
      price(2000, 'E10', 150.1),
    ],
  };
}

export const tokenBody = (over = {}) => ({
  access_token: TOKEN,
  expires_in: '43199',
  token_type: 'BearerToken',
  ...over,
});

/** `token` or `prices` from an API URL. */
export function kindOf(url) {
  const path = new URL(url).pathname;
  if (path === '/oauth/client_credential/accesstoken') return 'token';
  if (/^\/FuelPriceCheck\/v[12]\/fuel\/prices$/.test(path)) return 'prices';
  return null;
}

export const real = (url) => (kindOf(url) === 'token' ? tokenBody() : allPrices());

export function json(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

/** The refusal of the token endpoint for bad credentials (Apigee OAuth). */
export const invalidClient = () =>
  json({ ErrorCode: 'invalid_client', Error: 'ClientId is Invalid' }, { status: 401 });

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** A scripted Fuel API: every request is recorded with the virtual time. */
export function createApi(world = real) {
  const api = { world, calls: [], open: 0, peak: 0, clock: null };
  api.of = (kind) => api.calls.filter((c) => kindOf(c.url) === kind);
  api.fetch = async (url, init) => {
    const call = { url: String(url), init, at: api.clock.elapsed, wall: api.clock.wall() };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world(call.url, api, call);
      if (answer === 'timeout' || answer === 'network')
        return await abortable(init?.signal, answer);
      if (answer instanceof Response) return answer;
      return json(answer);
    } finally {
      api.open -= 1;
    }
  };
  return api;
}

export function createdDevices(config) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevices(gladys, normalizeConfig(config));
}

export async function setup({
  config = BASE,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  const wall = { offset: 0 };
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new FuelPricesApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
  };
  /** Advances until `predicate()` holds, failing (never hanging) past `limit` virtual ms. */
  const until = async (predicate, { step = SECOND, limit = HOUR } = {}) => {
    for (let spent = 0; spent <= limit; spent += step) {
      if (predicate()) return;
      await wait(step);
    }
    throw new Error(`until: not reached within ${limit} ms`);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, begin, until, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));
