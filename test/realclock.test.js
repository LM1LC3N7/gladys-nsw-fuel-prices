// -----------------------------------------------------------------------------
// The app on the REAL moving clock (performance.now, Date.now, setTimeout) sped
// up 360 times (720 for the refusal), against a real local HTTP server playing the Fuel API: the
// rounds really start at the interval (measured on the method that decides),
// the token is reused, the timers stay bounded. A second server refuses the
// credentials: one call, then none.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { FuelPricesApp } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { BASE, HOUR, KEY, SECRET, allPrices, createdDevices, tokenBody } from './helpers/setup.js';

const SPEED = 360;

async function serve(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function start(t, { base, clock, config }) {
  const gladys = createFakeGladys({
    selector: 'nsw-fuel-prices',
    config,
    devices: createdDevices(config),
  });
  const quiet = () => {};
  const app = new FuelPricesApp({
    gladys,
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    fetchImpl: (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.any([init.signal, AbortSignal.timeout(5000)]) }),
    apiBase: base,
  });
  // Cleanup in t.after: a failing or hanging assertion never leaves the app alive.
  t.after(async () => {
    await app.stop();
    clock.close();
  });
  return { gladys, app };
}

test('real clock x360: one round per hour, the token reused', async (t) => {
  const clock = realClock({ speed: SPEED });
  const requests = [];
  const base = await serve(t, (req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url.startsWith('/oauth/') ? tokenBody() : allPrices()));
  });
  const { gladys, app } = start(t, { base, clock, config: BASE });
  await gladys.connect();
  const spy = spyOn(app, 'round', clock);
  t.after(() => spy.restore());
  await app.start(BASE);
  const gaps = await measurePeriod(spy, { count: 3, period: HOUR });
  assert.equal(gaps.length, 2);
  await app.stop();
  const tokens = requests.filter((r) => r.url.startsWith('/oauth/'));
  const prices = requests.filter((r) => r.url === '/FuelPriceCheck/v1/fuel/prices');
  assert.equal(tokens.length, 1);
  // The third round may be stopped before its prices call.
  assert.ok(prices.length >= 2 && prices.length <= 3, `${prices.length} reads`);
  assert.match(prices[0].headers['user-agent'], /^gladys-nsw-fuel-prices\//);
  assert.equal(prices[0].headers.apikey, KEY);
  assert.ok(clock.timersSet < 40, `${clock.timersSet} timers`);
  assert.equal(gladys.fake.connectionStatus.connected, true);
});

test('real clock x720: credentials refused is one call, then nothing for hours', async (t) => {
  const clock = realClock({ speed: 720 });
  let calls = 0;
  const base = await serve(t, (req, res) => {
    calls += 1;
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"ErrorCode":"invalid_client","Error":"ClientId is Invalid"}');
  });
  const { gladys, app } = start(t, { base, clock, config: BASE });
  await gladys.connect();
  await app.start(BASE);
  await clock.sleep(3 * HOUR);
  assert.equal(calls, 1);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  assert.match(gladys.fake.connectionStatus.message.en, /refused the API key or secret/);
  const statuses = JSON.stringify(gladys.fake.connectionStatuses);
  assert.ok(!statuses.includes(KEY) && !statuses.includes(SECRET));
});
