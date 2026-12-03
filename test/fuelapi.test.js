// The Fuel API helpers: times of Sydney, the request timestamp, the token,
// the refusal, the strict reading of the all-prices answer.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isCredentialRefusal,
  nextSydneyMonth,
  readAllPrices,
  readCents,
  readLocalTime,
  readRetryAfter,
  readToken,
  requestTimestamp,
  sydneyMonth,
} from '../src/fuelapi.js';
import { HOUR, allPrices, price, station } from './helpers/setup.js';

test('lastupdated: Sydney wall time, daylight saving and its edges', () => {
  // December: AEDT, UTC+11.
  assert.equal(readLocalTime('03/12/2026 10:00:00'), Date.UTC(2026, 11, 2, 23, 0, 0));
  assert.equal(readLocalTime('2026-12-03 10:00:00'), Date.UTC(2026, 11, 2, 23, 0, 0));
  // July: AEST, UTC+10.
  assert.equal(readLocalTime('01/07/2026 00:30:00'), Date.UTC(2026, 5, 30, 14, 30, 0));
  // 5 April 2026, 02:30 happens twice (03:00 AEDT back to 02:00 AEST): the earlier one.
  assert.equal(readLocalTime('05/04/2026 02:30:00'), Date.UTC(2026, 3, 4, 15, 30, 0));
  // 4 October 2026, 02:30 does not exist (02:00 AEST to 03:00 AEDT): read one hour on.
  assert.equal(readLocalTime('04/10/2026 02:30:00'), Date.UTC(2026, 9, 3, 16, 30, 0));
  // Midnight on both sides.
  assert.equal(readLocalTime('01/01/2027 00:00:00'), Date.UTC(2026, 11, 31, 13, 0, 0));
  assert.equal(readLocalTime('31/12/2026 23:59:59'), Date.UTC(2026, 11, 31, 12, 59, 59));
  for (const bad of [
    '31/02/2026 10:00:00',
    '03/12/2026 24:00:00',
    '3/12/2026 10:00:00',
    '',
    null,
    1,
    '01/01/1990 00:00:00',
  ]) {
    assert.equal(readLocalTime(bad), null, String(bad));
  }
});

test('the month of the counter is the Sydney month', () => {
  assert.equal(sydneyMonth(Date.UTC(2026, 11, 31, 12, 59, 59)), '2026-12');
  assert.equal(sydneyMonth(Date.UTC(2026, 11, 31, 13, 0, 0)), '2027-01');
  assert.equal(nextSydneyMonth(Date.UTC(2026, 11, 3)), Date.UTC(2026, 11, 31, 13, 0, 0));
  assert.equal(nextSydneyMonth(Date.UTC(2026, 5, 10)), Date.UTC(2026, 5, 30, 14, 0, 0));
});

test('requesttimestamp: UTC, 12-hour clock with AM/PM', () => {
  assert.equal(requestTimestamp(Date.UTC(2026, 11, 3, 0, 5, 9)), '03/12/2026 12:05:09 AM');
  assert.equal(requestTimestamp(Date.UTC(2026, 11, 3, 13, 0, 0)), '03/12/2026 01:00:00 PM');
  assert.equal(requestTimestamp(Date.UTC(2026, 11, 3, 12, 0, 0)), '03/12/2026 12:00:00 PM');
});

test('the token: string or number lifetime, bounded; unreadable lifetime is 1 h', () => {
  assert.deepEqual(readToken({ access_token: 'abcdefgh1', expires_in: '43199' }), {
    token: 'abcdefgh1',
    lifetime: 43199000,
  });
  assert.equal(readToken({ access_token: 'abcdefgh1', expires_in: 9e9 }).lifetime, 13 * HOUR);
  assert.equal(readToken({ access_token: 'abcdefgh1', expires_in: '12h' }).lifetime, HOUR);
  assert.equal(readToken({ access_token: 'abcdefgh1', expires_in: 0 }).lifetime, HOUR);
  assert.equal(readToken({ access_token: 'a b' }), null);
  assert.equal(readToken({ expires_in: 10 }), null);
  assert.equal(readToken([]), null);
});

test('a refusal of the credentials is only invalid_client on a 401 or 400', () => {
  const r = (status, body) => isCredentialRefusal({ ok: false, status, body });
  assert.equal(r(401, { ErrorCode: 'invalid_client', Error: 'ClientId is Invalid' }), true);
  assert.equal(r(400, { error: 'invalid_client' }), true);
  assert.equal(r(401, { fault: { faultstring: 'Invalid Access Token' } }), false);
  assert.equal(r(403, { ErrorCode: 'invalid_client' }), false);
  assert.equal(r(500, { ErrorCode: 'invalid_client' }), false);
  assert.equal(r(401, null), false);
  assert.equal(r(401, ['invalid_client']), false);
});

test('Retry-After: seconds or a date against the server date', () => {
  assert.equal(readRetryAfter('120', null), 120000);
  assert.equal(
    readRetryAfter('Thu, 03 Dec 2026 10:02:00 GMT', Date.UTC(2026, 11, 3, 10, 0, 0)),
    120000,
  );
  assert.equal(readRetryAfter('Thu, 03 Dec 2026 10:02:00 GMT', null), null);
  assert.equal(readRetryAfter('soon', null), null);
});

test('cents: numbers within 20 to 1000, plain decimal strings; never 0 or text', () => {
  assert.equal(readCents(189.9), 189.9);
  assert.equal(readCents('189.9'), 189.9);
  for (const bad of [0, 1.899, 1500, '', ' ', 'n/a', null, NaN, Infinity, '1e2']) {
    assert.equal(readCents(bad), null, String(bad));
  }
});

test('the all-prices answer: strict, Maps, latest price kept, bounded', () => {
  const body = allPrices();
  body.stations.push(
    { code: 'constructor', name: 'Ctor' },
    { name: 'no code' },
    station(5, { state: 'QLD' }),
  );
  body.prices.push(
    price(1001, 'E10', 179.9, { lastupdated: '01/12/2026 10:00:00' }),
    price('constructor', 'e10', 150),
    price(5, 'E10', 150, { state: 'QLD' }),
  );
  const data = readAllPrices(body);
  assert.equal(data.prices.get('nsw-1001').get('E10').cents, 189.9, 'the later price wins');
  assert.equal(data.prices.get('nsw-constructor').get('E10').cents, 150);
  assert.equal(data.stations.get('nsw-constructor').name, 'Ctor');
  assert.equal(data.skipped, 3);
  assert.equal({}.polluted, undefined);
  assert.equal(readAllPrices({ stations: [] }), null);
  assert.equal(readAllPrices({ stations: [], prices: new Array(200001).fill(null) }), null);
  assert.equal(readAllPrices(null), null);
});

test('a price without a readable time is left out (unknown, never kept)', () => {
  const data = readAllPrices({
    stations: [station(1)],
    prices: [
      price(1, 'E10', 150, { lastupdated: 'yesterday' }),
      price(1, 'U91', 160, { lastupdated: null }),
    ],
  });
  assert.equal(data.prices.size, 0);
  assert.equal(data.skipped, 2);
});
