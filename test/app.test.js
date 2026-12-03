// -----------------------------------------------------------------------------
// The app on a virtual clock against a scripted Fuel API: pace, quota,
// token, refusals, pauses, publication, /data, status.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { MONTHLY_BUDGET } from '../src/constants.js';
import { normalizeConfig } from '../src/config.js';
import { createMemoryStore } from '../src/store.js';
import {
  BASE,
  F,
  HOUR,
  KEY,
  MINUTE,
  NEARBY,
  SECOND,
  SECRET,
  START,
  TOKEN,
  allPrices,
  createApi,
  invalidClient,
  json,
  kindOf,
  price,
  published,
  real,
  setup,
  station,
  sydney,
  tokenBody,
} from './helpers/setup.js';

const E10 = (code) => F(`station:nsw-${code}`, 'price_e10');
const U91 = (code) => F(`station:nsw-${code}`, 'price_u91');
const status = (fake) => fake.connectionStatus;
const noSecret = (t, text) => {
  for (const secret of [KEY, SECRET, TOKEN, Buffer.from(`${KEY}:${SECRET}`).toString('base64')]) {
    assert.ok(!text.includes(secret), `${t}: a secret leaked`);
  }
};

test('first round: one token, one prices call, the documented headers, prices in dollars', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.equal(s.api.of('token').length, 1);
  assert.equal(s.api.of('prices').length, 1);
  const tokenCall = s.api.of('token')[0];
  assert.equal(
    tokenCall.url,
    'https://api.onegov.nsw.gov.au/oauth/client_credential/accesstoken?grant_type=client_credentials',
  );
  assert.equal(
    tokenCall.init.headers.Authorization,
    `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString('base64')}`,
  );
  const call = s.api.of('prices')[0];
  assert.equal(call.url, 'https://api.onegov.nsw.gov.au/FuelPriceCheck/v1/fuel/prices');
  const h = call.init.headers;
  assert.equal(h.Authorization, `Bearer ${TOKEN}`);
  assert.equal(h.apikey, KEY);
  assert.match(h.transactionid, /^[0-9a-f-]{36}$/);
  assert.match(h.requesttimestamp, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2} (AM|PM)$/);
  assert.equal(h.Accept, 'application/json');
  assert.match(
    h['User-Agent'],
    /^gladys-nsw-fuel-prices\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/LM1LC3N7\/gladys-nsw-fuel-prices\)$/,
  );
  assert.equal(call.init.redirect, 'error');
  // The two calls are 2 s apart at least.
  assert.ok(call.at - tokenCall.at >= 2 * SECOND);
  assert.deepEqual(published(s.fake, E10(1001)), [1.899]);
  assert.deepEqual(published(s.fake, U91(1001)), [1.959]);
  assert.deepEqual(published(s.fake, E10(1002)), [1.855]);
  assert.equal(status(s.fake).connected, true);
  assert.match(status(s.fake).message.en, /2 call\(s\) counted this month/);
  assert.equal(s.store.data.quota.calls, 2);
  assert.equal(s.store.data.quota.month, '2026-12');
  // The FuelCheck names reach the devices.
  const names = s.fake.discoveredDevices.map((d) => d.name);
  assert.ok(names.includes('Station 1001'), names.join());
  for (const [what, text] of [
    ['logs', s.lines.join('\n')],
    ['status', JSON.stringify(s.fake.connectionStatuses)],
    ['data', JSON.stringify(s.store.data)],
  ]) {
    noSecret(what, text);
  }
});

test('v2 for New South Wales and Tasmania; a Tasmanian station by TAS:code', async (t) => {
  const config = { ...BASE, region: 'nsw_tas', stations: '1001, TAS:77' };
  const api = createApi((url) => {
    if (kindOf(url) === 'token') return tokenBody();
    const body = allPrices();
    body.stations.push(
      station(77, { state: 'TAS' }),
      station(1001, { state: 'TAS', name: 'Other' }),
    );
    body.prices.push(
      price(77, 'E10', 201.9, { state: 'TAS' }),
      price(1001, 'E10', 111.1, { state: 'TAS' }),
    );
    return body;
  });
  const s = await setup({ config, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.equal(
    s.api.of('prices')[0].url,
    'https://api.onegov.nsw.gov.au/FuelPriceCheck/v2/fuel/prices',
  );
  assert.deepEqual(published(s.fake, F('station:tas-77', 'price_e10')), [2.019]);
  // The same code in another state is another station.
  assert.deepEqual(published(s.fake, E10(1001)), [1.899]);
});

test('a Tasmanian station with the New South Wales region is refused by name', () => {
  const config = normalizeConfig({ ...BASE, stations: '1001, TAS:77' });
  assert.deepEqual(
    config.stations.map((s) => s.id),
    ['nsw-1001'],
  );
  assert.ok(config.errors.some((e) => e.code === 'needs_tasmania'));
});

test('one read per interval; the token is reused until 10 min before its end', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.api.of('prices').length === 1);
  await s.wait(HOUR - 10 * SECOND);
  assert.equal(s.api.of('prices').length, 1, 'never before the interval');
  await s.until(() => s.api.of('prices').length === 2, { limit: MINUTE });
  assert.equal(s.api.of('token').length, 1, 'token reused');
  // 12 h of reads: the token (43 199 s) is renewed once, 10 min before its end.
  await s.wait(11 * HOUR);
  await s.until(() => s.api.of('prices').length === 13, { limit: MINUTE });
  assert.equal(s.api.of('token').length, 2);
  const starts = s.api.of('prices').map((c) => c.at);
  for (let i = 1; i < starts.length; i += 1) {
    assert.ok(starts[i] - starts[i - 1] >= HOUR - SECOND, `gap ${i}: ${starts[i] - starts[i - 1]}`);
  }
  assert.equal(s.store.data.quota.calls, 15);
});

test('an unchanged price is not published again; a new source time or value is', async (t) => {
  let cents = 189.9;
  let at = START - HOUR;
  const api = createApi((url) => {
    if (kindOf(url) === 'token') return tokenBody();
    const body = allPrices();
    body.prices[0] = price(1001, 'E10', cents, { lastupdated: sydney(at) });
    return body;
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.api.of('prices').length === 1);
  await s.wait(HOUR);
  await s.until(() => s.api.of('prices').length === 2);
  assert.deepEqual(published(s.fake, E10(1001)), [1.899]);
  assert.deepEqual(published(s.fake, U91(1001)), [1.959]);
  cents = 179.9;
  at = START + 30 * MINUTE;
  await s.wait(HOUR);
  await s.until(() => s.api.of('prices').length === 3);
  assert.deepEqual(published(s.fake, E10(1001)), [1.899, 1.799]);
  assert.deepEqual(published(s.fake, U91(1001)), [1.959]);
});

test('after a restart, the same prices are not published again (marks in /data)', async (t) => {
  const store = createMemoryStore();
  const a = await setup({ store });
  await a.begin();
  await a.until(() => a.api.of('prices').length === 1);
  await a.app.stop();
  const b = await setup({ store, start: START + 2 * HOUR });
  t.after(() => b.app.stop());
  await b.begin();
  await b.until(() => b.api.of('prices').length === 1);
  assert.deepEqual(published(b.fake, E10(1001)), []);
});

test('unknown stays unknown: too old, absurd, missing or without time is never published', async (t) => {
  const api = createApi((url) => {
    if (kindOf(url) === 'token') return tokenBody();
    return {
      stations: [station(1001), station(1002)],
      prices: [
        price(1001, 'E10', 189.9, { lastupdated: sydney(START - 31 * 24 * HOUR) }),
        price(1001, 'U91', 0),
        price(1002, 'E10', '', {}),
        price(1002, 'U91', 199.9, { lastupdated: 'yesterday' }),
      ],
    };
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  for (const id of [E10(1001), U91(1001), E10(1002), U91(1002)]) {
    assert.deepEqual(published(s.fake, id), [], id);
  }
  assert.match(status(s.fake).message.en, /no current price for Ethanol 94 \(E10\), Unleaded 91/);
});

test('an empty answer or another shape publishes nothing and says so', async (t) => {
  for (const [body, kind] of [
    [{ stations: [], prices: [] }, /no price at all/],
    [[1, 2], /not readable/],
  ]) {
    const api = createApi((url) => (kindOf(url) === 'token' ? tokenBody() : body));
    const s = await setup({ api });
    t.after(() => s.app.stop());
    await s.begin();
    await s.until(() => s.app.lastRead !== null);
    assert.equal(s.fake.states.length, 0);
    assert.equal(status(s.fake).connected, false);
    assert.match(status(s.fake).message.en, kind);
  }
});

test('a station code not in FuelCheck is said in the status', async (t) => {
  const s = await setup({ config: { ...BASE, stations: '1001, 9999' } });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.match(status(s.fake).message.en, /Fuel station 9999: not found in FuelCheck/);
});

test('cheapest nearby: lowest price in the circle, the nearest on a tie, recent prices only', async (t) => {
  const api = createApi((url) => {
    if (kindOf(url) === 'token') return tokenBody();
    const body = allPrices();
    // The far tie comes first in the answer: the nearest must still win.
    body.stations.unshift(
      station(3000, {
        brand: 'Cheap',
        name: 'Old',
        location: { latitude: -33.87, longitude: 151.21 },
      }),
      station(3001, {
        brand: 'Tie',
        name: 'Far tie',
        location: { latitude: -33.9, longitude: 151.2 },
      }),
    );
    body.prices.push(
      price(3000, 'E10', 100.0, { lastupdated: sydney(START - 8 * 24 * HOUR) }),
      price(3001, 'E10', 185.5),
    );
    return body;
  });
  const s = await setup({ config: NEARBY, api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  // 2000 (150.1) is 120 km away; 3000 is too old; 1002 and 3001 tie, 1002 is nearer.
  assert.deepEqual(published(s.fake, F('nearby:1', 'price_e10')), [1.855]);
  const [text] = published(s.fake, F('nearby:1', 'station_e10'));
  assert.match(text, /^Brand Station 1002, 1002 George St, Sydney NSW 2000 \(\d+\.\d km\)$/);
  assert.deepEqual(published(s.fake, F('nearby:1', 'price_u91')), [1.959]);
});

test('a new configuration uses the prices read within 2 h, without a call', async (t) => {
  const s = await setup({ config: { ...BASE, stations: '1001' }, devices: [] });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  const calls = s.api.calls.length;
  const next = { ...BASE, stations: '1001, 1002' };
  s.gladys.devices = (await import('./helpers/setup.js')).createdDevices(next);
  await s.begin(next);
  assert.equal(s.api.calls.length, calls);
  assert.deepEqual(published(s.fake, E10(1002)), [1.855]);
});

test('a restart never reads sooner than the interval (time of the last read in /data)', async (t) => {
  const store = createMemoryStore({ lastAttemptAt: START - 20 * MINUTE });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(40 * MINUTE - 5 * SECOND);
  assert.equal(s.api.calls.length, 0);
  await s.until(() => s.api.of('prices').length === 1, { limit: MINUTE });
});

test('/data unreadable: no read before one interval after the start, the file left alone', async (t) => {
  const store = createMemoryStore(undefined, { status: 'unreadable' });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(HOUR - 10 * SECOND);
  assert.equal(s.api.calls.length, 0);
  assert.equal(store.saves, 0);
  assert.match(status(s.fake).message.en, /unreadable/);
  await s.until(() => s.api.of('prices').length === 1, { limit: MINUTE });
});

test('a /data date in the future is not believed', async (t) => {
  const store = createMemoryStore({ lastAttemptAt: START + 5 * HOUR });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.match(status(s.fake).message.en, /does not tell when the Fuel API was last read/);
  await s.wait(HOUR - 10 * SECOND);
  assert.equal(s.api.calls.length, 0);
  await s.until(() => s.api.of('prices').length === 1, { limit: MINUTE });
});

test('credentials refused (invalid_client): one call, then none, kept in /data', async (t) => {
  const api = createApi(() => invalidClient());
  const store = createMemoryStore();
  const s = await setup({ api, store });
  await s.begin();
  await s.until(() => s.app.refused);
  await s.wait(10 * HOUR);
  assert.equal(s.api.calls.length, 1);
  assert.match(status(s.fake).message.en, /refused the API key or secret/);
  assert.equal(status(s.fake).connected, false);
  assert.match(store.data.refused.a, /^[0-9a-f]{2}$/);
  noSecret('data', JSON.stringify(store.data));
  await s.app.stop();
  // A restart with the same credentials: still nothing.
  const b = await setup({ api, store, start: START + 11 * HOUR });
  await b.begin();
  await b.wait(5 * HOUR);
  assert.equal(api.calls.length, 1);
  await b.app.stop();
  // New credentials: the token tried at once, the prices at their time.
  api.world = real;
  const c = await setup({ api, store, config: { ...BASE, api_secret: 'ANOTHERSECRET123' } });
  t.after(() => c.app.stop());
  await c.begin();
  await c.until(() => c.api.of('token').length === 2, { limit: MINUTE });
  assert.equal(c.app.refused, false);
  await c.until(() => c.api.of('prices').length === 1, { limit: 2 * HOUR, step: MINUTE });
  assert.equal(store.data.refused, null);
});

test('the test button tries refused credentials once per press, never by itself', async (t) => {
  const api = createApi(() => invalidClient());
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.refused);
  assert.match(s.app.testConnection().en, /tried again now/);
  await s.wait(5 * SECOND);
  assert.equal(api.calls.length, 2);
  await s.wait(3 * HOUR);
  assert.equal(api.calls.length, 2);
  api.world = real;
  s.app.testConnection();
  await s.until(() => !s.app.refused);
  await s.until(() => api.of('prices').length === 1, { limit: 2 * HOUR });
});

test('a new secret is tried even when its 8-bit fingerprints coincide', async (t) => {
  // A fixed salt; secrets whose fingerprints coincide with the refused one's.
  const salt = '0123456789abcdef0123456789abcdef';
  const print = (secret, label) =>
    createHash('sha256')
      .update(JSON.stringify([label, salt, KEY, secret]))
      .digest('hex')
      .slice(0, 2);
  const find = (a, b) => {
    for (let i = 0; i < 1_000_000; i += 1) {
      const other = `OTHERSECRET${i}`;
      if (
        (print(other, 'a') === print(SECRET, 'a')) === a &&
        (print(other, 'b') === print(SECRET, 'b')) === b
      ) {
        return other;
      }
    }
    throw new Error('none found');
  };
  const both = find(true, true);
  const onlyA = find(true, false);
  const onlyB = find(false, true);
  const api = createApi(() => invalidClient());
  const store = createMemoryStore({ salt });
  const s = await setup({ api, store });
  await s.begin();
  await s.until(() => s.app.refused);
  api.world = real;
  // In this process: the full fingerprint decides, even when both 8-bit ones coincide.
  await s.begin({ ...BASE, api_secret: both });
  await s.until(() => api.of('token').length === 2, { limit: MINUTE });
  assert.equal(s.app.refused, false);
  await s.app.stop();
  // After a restart: the two 8-bit fingerprints must both match.
  for (const other of [onlyA, onlyB]) {
    store.data = { salt, refused: { a: print(SECRET, 'a'), b: print(SECRET, 'b') } };
    const b = await setup({ api, store, config: { ...BASE, api_secret: other } });
    t.after(() => b.app.stop());
    await b.begin();
    assert.equal(b.app.refused, false, other);
    await b.app.stop();
  }
  // The same secret after a restart: still refused.
  store.data = { salt, refused: { a: print(SECRET, 'a'), b: print(SECRET, 'b') } };
  const c = await setup({ api, store });
  t.after(() => c.app.stop());
  await c.begin();
  assert.equal(c.app.refused, true);
});

test('a token 401 without invalid_client, a 403 or a 400: a pause, never a refusal', async (t) => {
  for (const answer of [
    () => json({ fault: 'x' }, { status: 401 }),
    () => json({ ErrorCode: 'invalid_client' }, { status: 403 }),
    () => json({ error: 'invalid_request' }, { status: 400 }),
    () => new Response('<html>', { status: 401 }),
  ]) {
    const api = createApi(answer);
    const s = await setup({ api });
    t.after(() => s.app.stop());
    await s.begin();
    await s.until(() => s.app.lastRead !== null);
    assert.equal(s.app.refused, false);
    assert.match(status(s.fake).message.en, /Unexpected answer from the Fuel API \(HTTP 40[013]\)/);
    assert.ok(s.app.pausedFor() >= 15 * MINUTE - SECOND);
    assert.equal(s.store.data.refused, null);
  }
});

test('prices 401 on a kept token: one new token and one more try; on a fresh token: a pause', async (t) => {
  let refuse = false;
  const api = createApi((url) => {
    if (kindOf(url) === 'token') return tokenBody();
    return refuse
      ? json({ fault: { faultstring: 'Invalid Access Token' } }, { status: 401 })
      : allPrices();
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => api.of('prices').length === 1);
  refuse = true;
  await s.wait(HOUR);
  await s.until(() => api.of('prices').length === 3);
  await s.wait(10 * SECOND);
  // Token kept, refused: a new token, one more try, refused again: a pause, no refusal.
  assert.equal(api.of('token').length, 2);
  assert.equal(api.of('prices').length, 3);
  assert.equal(s.app.refused, false);
  assert.ok(s.app.pausedFor() > 0);
  assert.match(status(s.fake).message.en, /refused a token it had just given/);
  await s.wait(30 * MINUTE);
  assert.equal(api.of('prices').length, 3, 'paused');
});

test('429: a pause after Retry-After, kept in /data, holding a restart', async (t) => {
  const api = createApi((url) =>
    kindOf(url) === 'token'
      ? tokenBody()
      : json({}, { status: 429, headers: { 'retry-after': '7200' } }),
  );
  const store = createMemoryStore();
  const s = await setup({ api, store });
  await s.begin();
  await s.until(() => api.of('prices').length === 1);
  await s.wait(SECOND);
  assert.ok(s.app.pausedFor() >= 2 * HOUR - MINUTE);
  assert.ok(store.data.pause.until >= START + 2 * HOUR - MINUTE);
  assert.match(status(s.fake).message.en, /slow down \(429\): calls paused until/);
  await s.app.stop();
  api.world = real;
  const b = await setup({ api, store, start: START + HOUR + 5 * MINUTE });
  t.after(() => b.app.stop());
  await b.begin();
  await b.wait(50 * MINUTE);
  assert.equal(api.of('prices').length, 1);
  await b.until(() => api.of('prices').length === 2, { limit: 20 * MINUTE });
});

test('5xx: pauses doubled, bounded to 6 h; a good answer ends them', async (t) => {
  let fail = true;
  const api = createApi((url) =>
    kindOf(url) === 'token' ? tokenBody() : fail ? json({}, { status: 503 }) : allPrices(),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  const pauses = [];
  for (let i = 0; i < 7; i += 1) {
    await s.until(() => api.of('prices').length === i + 1, { limit: 8 * HOUR, step: MINUTE });
    await s.wait(SECOND);
    pauses.push(Math.ceil(s.app.pausedFor() / MINUTE));
  }
  for (const [i, expected] of [15, 30, 60].entries()) {
    assert.ok(Math.abs(pauses[i] - expected) <= 1, `pause ${i}: ${pauses[i]} min`);
  }
  assert.ok(pauses.every((p) => p <= 360));
  assert.ok(pauses[6] >= 359, `${pauses[6]} min`);
  fail = false;
  await s.until(() => s.app.lastRead?.ok, { limit: 8 * HOUR, step: MINUTE });
  assert.equal(s.store.data.pause, null);
});

test('the monthly budget: no call past it, the next Sydney month starts again', async (t) => {
  const store = createMemoryStore({ quota: { month: '2026-12', calls: MONTHLY_BUDGET - 1 } });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  // The token was the last call of the budget; the prices never left.
  assert.equal(s.api.calls.length, 1);
  assert.equal(store.data.quota.calls, MONTHLY_BUDGET);
  await s.wait(5 * HOUR);
  assert.equal(s.api.calls.length, 1);
  assert.match(
    status(s.fake).message.en,
    /calls made this month .* reads stopped until Jan 1, 00:00/,
  );
  assert.match(s.app.testConnection().en, /reads stopped/);
  // 1 January 00:00 in Sydney = 31 December 13:00 UTC.
  const left = Date.UTC(2026, 11, 31, 13, 0, 0) - s.clock.wall();
  await s.wait(left - MINUTE);
  assert.equal(s.api.calls.length, 1);
  await s.until(() => s.api.of('prices').length === 1, { limit: 2 * HOUR, step: MINUTE });
  assert.equal(store.data.quota.month, '2027-01');
  // The token of December has ended: a new one, then the prices.
  assert.equal(store.data.quota.calls, 2);
});

test('a clock gone back never resets the count; an unreadable count is half spent', async (t) => {
  const store = createMemoryStore({ quota: { month: '2027-02', calls: 50 } });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.deepEqual(store.data.quota, { month: '2027-02', calls: 52 });
  const store2 = createMemoryStore({ quota: { month: 'x', calls: -1 } });
  const b = await setup({ store: store2 });
  t.after(() => b.app.stop());
  await b.begin();
  await b.until(() => b.app.lastRead !== null);
  assert.deepEqual(store2.data.quota, {
    month: '2026-12',
    calls: Math.floor(MONTHLY_BUDGET / 2) + 2,
  });
});

test('the count is saved before the call leaves', async (t) => {
  const store = createMemoryStore();
  const counts = [];
  const api = createApi((url) => {
    counts.push(store.data?.quota?.calls);
    return real(url);
  });
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.deepEqual(counts, [1, 2]);
});

test('getConfig failing in connected: retried, the status says so, then reads', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  const original = s.gladys.getConfig.bind(s.gladys);
  let fails = 2;
  s.gladys.getConfig = async () => {
    if (fails > 0) {
      fails -= 1;
      throw new Error('down');
    }
    return original();
  };
  s.app.connected();
  await s.wait(SECOND);
  assert.match(status(s.fake).message.en, /could not be read from Gladys; next try in 5 s/);
  await s.until(() => s.api.of('prices').length === 1, { limit: MINUTE });
  assert.equal(fails, 0);
});

test('a reconnection never reads sooner than the interval', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.app.connected();
  await s.until(() => s.api.of('prices').length === 1);
  await s.app.disconnected();
  await s.app.connected();
  await s.wait(30 * MINUTE);
  assert.equal(s.api.of('prices').length, 1);
});

test('missing credentials or nothing followed: no call, said in the status', async (t) => {
  for (const [config, text] of [
    [{ ...BASE, api_secret: '' }, /No API key or secret/],
    [{ ...BASE, stations: '' }, /Nothing to follow/],
  ]) {
    const s = await setup({ config });
    t.after(() => s.app.stop());
    await s.begin();
    await s.wait(2 * HOUR);
    assert.equal(s.api.calls.length, 0);
    assert.match(status(s.fake).message.en, text);
  }
});

test('an oversized answer is cut before it is read in full', async (t) => {
  let pulled = 0;
  const api = createApi((url) => {
    if (kindOf(url) === 'token') return tokenBody();
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    const body = new ReadableStream({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(chunk);
      },
    });
    return new Response(body, { headers: { 'content-type': 'application/json' } });
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.ok(pulled <= 30, `${pulled} MB pulled`);
  assert.match(status(s.fake).message.en, /too large/);
});

test('a hung call is cut at 60 s; a stop cuts it at once and arms nothing more', async (t) => {
  const api = createApi((url) => (kindOf(url) === 'token' ? tokenBody() : 'timeout'));
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null, { limit: 2 * MINUTE });
  assert.match(status(s.fake).message.en, /did not answer in time/);
  await s.wait(HOUR);
  await s.until(() => api.of('prices').length === 2, { limit: MINUTE });
  await s.app.stop();
  await s.wait(SECOND);
  assert.equal(api.open, 0);
  assert.equal(s.clock.pending, 0);
  await s.wait(5 * HOUR);
  assert.equal(api.of('prices').length, 2);
});

test('a save of /data that fails is said; the reads go on at the interval', async (t) => {
  const store = createMemoryStore();
  store.failSave = true;
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(HOUR + MINUTE);
  assert.match(status(s.fake).message.en, /could not be written in \/data/);
  await s.wait(2 * HOUR);
  assert.equal(s.api.of('prices').length, 3);
});

test('devices not created in Gladys get no state; Discovery lists them', async (t) => {
  const s = await setup({ created: false, config: NEARBY });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.equal(s.fake.states.length, 0);
  await s.app.scan();
  const ids = s.fake.discoveredDevices.map((d) => d.external_id);
  assert.deepEqual(ids, [
    `ext:nsw-fuel-prices:station:nsw-1001`,
    `ext:nsw-fuel-prices:station:nsw-1002`,
    `ext:nsw-fuel-prices:nearby:1`,
  ]);
  assert.equal(s.api.of('prices').length, 1, 'Discovery never reads');
});

test('a test-button try that works reads the prices only when they are due', async (t) => {
  const store = createMemoryStore();
  const api = createApi(() => invalidClient());
  // Refused in a previous process: kept in /data with its salt.
  const a = await setup({ api, store, start: START - 20 * MINUTE });
  await a.begin();
  await a.app.stop();
  store.data = { ...store.data, lastAttemptAt: START - 10 * MINUTE };
  api.calls.length = 0;
  api.world = invalidClient;
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  s.app.testConnection();
  await s.until(() => s.app.refused && api.calls.length === 1);
  api.world = real;
  s.app.testConnection();
  await s.until(() => !s.app.refused);
  await s.wait(30 * MINUTE);
  assert.equal(api.of('prices').length, 0, 'not due yet');
  await s.until(() => api.of('prices').length === 1, { limit: 30 * MINUTE });
});

test('a token call that fails: one per interval, even across restarts', async (t) => {
  const api = createApi(() => 'network');
  const store = createMemoryStore();
  const a = await setup({ api, store });
  await a.begin();
  await a.until(() => api.calls.length === 1);
  await a.app.stop();
  const b = await setup({ api, store, start: START + 10 * MINUTE });
  t.after(() => b.app.stop());
  await b.begin();
  await b.wait(45 * MINUTE);
  assert.equal(api.calls.length, 1);
  await b.until(() => api.calls.length === 2, { limit: 10 * MINUTE });
});

test('a token near its end (under 10 min left) is renewed before the call', async (t) => {
  const api = createApi((url) =>
    kindOf(url) === 'token' ? tokenBody({ expires_in: '3900' }) : allPrices(),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => api.of('prices').length === 1);
  await s.wait(HOUR);
  await s.until(() => api.of('prices').length === 2, { limit: MINUTE });
  // 65 min of life, 60 min later: 5 min left, renewed.
  assert.equal(api.of('token').length, 2);
});

test('new credentials never reuse the token of the old ones', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.api.of('prices').length === 1);
  await s.begin({ ...BASE, api_key: 'NEWKEY0123456789' });
  await s.wait(HOUR);
  await s.until(() => s.api.of('prices').length === 2, { limit: MINUTE });
  const tokens = s.api.of('token');
  assert.equal(tokens.length, 2);
  assert.equal(
    tokens[1].init.headers.Authorization,
    `Basic ${Buffer.from(`NEWKEY0123456789:${SECRET}`).toString('base64')}`,
  );
  assert.equal(s.api.of('prices')[1].init.headers.apikey, 'NEWKEY0123456789');
});

test('prices 401 on a token just given: no new token, no second try, a pause', async (t) => {
  const api = createApi((url) =>
    kindOf(url) === 'token'
      ? tokenBody()
      : json({ fault: 'Invalid Access Token' }, { status: 401 }),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  await s.wait(10 * SECOND);
  assert.equal(api.of('token').length, 1);
  assert.equal(api.of('prices').length, 1);
  assert.ok(s.app.pausedFor() > 0);
  assert.equal(s.app.refused, false);
});

test('no call leaves during a pause, whoever asks', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.api.of('prices').length === 1);
  s.app.pauseUntilMono = s.clock.monotonic() + HOUR;
  const pending = s.app.request({ url: 'https://api.onegov.nsw.gov.au/x', headers: {} }, s.app.gen);
  await s.wait(5 * SECOND);
  const answer = await pending;
  assert.deepEqual(answer, { ok: false, kind: 'paused' });
  assert.equal(s.api.calls.length, 2);
});

test('a round asked before its time (early timer) is put back to its time', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.api.of('prices').length === 1);
  await s.app.runCycle(s.app.gen);
  await s.wait(10 * SECOND);
  assert.equal(s.api.calls.length, 2);
});

test('a 200 that is not JSON is unreadable, nothing published', async (t) => {
  const api = createApi((url) =>
    kindOf(url) === 'token'
      ? tokenBody()
      : new Response(JSON.stringify(allPrices()), { headers: { 'content-type': 'text/html' } }),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.app.lastRead !== null);
  assert.equal(s.fake.states.length, 0);
  assert.match(status(s.fake).message.en, /not readable/);
});

test('a token is used only with the credentials that got it; nothing runs while refused', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.until(() => s.api.of('prices').length === 1);
  // A token of other credentials left in memory: never sent.
  s.app.token = { ...s.app.token, print: 'other' };
  const pending = s.app.ensureToken(s.app.gen);
  await s.wait(5 * SECOND);
  assert.equal((await pending).fresh, true);
  assert.equal(s.api.of('token').length, 2);
  // Refused: a round asked by a timer does nothing.
  s.app.refused = true;
  s.app.nextDueMono = 0;
  await s.app.runCycle(s.app.gen);
  await s.wait(10 * SECOND);
  assert.equal(s.api.calls.length, 3);
});
