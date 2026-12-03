import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeConfig,
  readCredential,
  readFuels,
  readNumber,
  readStations,
} from '../src/config.js';
import { BASE, NEARBY } from './helpers/setup.js';

test('numbers: blank is absent, never 0; only plain decimals', () => {
  assert.equal(readNumber(''), null);
  assert.equal(readNumber('  '), null);
  assert.equal(readNumber(null), null);
  assert.ok(Number.isNaN(readNumber('1e3')));
  assert.ok(Number.isNaN(readNumber('0x10')));
  assert.equal(readNumber('-33.8688'), -33.8688);
});

test('credentials: shape only, never echoed', () => {
  assert.deepEqual(readCredential(' abcdefgh12 '), { value: 'abcdefgh12' });
  for (const bad of [
    'short',
    'with space inside',
    'accentué123',
    'a:b:cdefghij',
    'x'.repeat(129),
    'abc\ndefghij',
  ]) {
    assert.deepEqual(readCredential(bad), { error: 'credential_invalid' }, bad);
  }
  const config = normalizeConfig({ ...BASE, api_key: 'bad key with spaces' });
  assert.equal(config.key, null);
  assert.ok(!JSON.stringify(config.errors).includes('bad key'));
});

test('fuels: upper-cased, unique, 6 at most, default E10 U91 DL', () => {
  assert.deepEqual(readFuels('e10, u91 ;DL, E10'), { fuels: ['E10', 'U91', 'DL'] });
  assert.deepEqual(readFuels(''), { fuels: ['E10', 'U91', 'DL'] });
  assert.deepEqual(readFuels('A,B,C,D,E,F,G'), { error: 'fuels_too_many' });
  assert.deepEqual(readFuels('E-10'), { error: 'fuels_invalid' });
});

test('stations: codes, TAS:code, unique, 10 at most', () => {
  assert.deepEqual(readStations('1001, TAS:77 1001; nsw:1001'), {
    stations: [
      { state: 'NSW', code: '1001', id: 'nsw-1001' },
      { state: 'TAS', code: '77', id: 'tas-77' },
    ],
  });
  assert.deepEqual(readStations('QLD:5'), { error: 'stations_invalid' });
  assert.deepEqual(readStations('../x'), { error: 'stations_invalid' });
  assert.deepEqual(readStations('1:2:3'), { error: 'stations_invalid' });
  assert.deepEqual(readStations('1,2,3,4,5,6,7,8,9,10,11'), { error: 'stations_too_many' });
});

test('nearby: both coordinates, inside NSW/ACT/Tasmania, radius 1 to 50', () => {
  assert.deepEqual(normalizeConfig(NEARBY).nearby, {
    latitude: -33.8688,
    longitude: 151.2093,
    radiusKm: 5,
  });
  assert.equal(normalizeConfig(BASE).nearby, null);
  const half = normalizeConfig({ ...BASE, nearby_latitude: -33.8 });
  assert.equal(half.nearby, null);
  assert.ok(half.errors.some((e) => e.field === 'nearby_longitude' && e.code === 'required'));
  const outside = normalizeConfig({ ...NEARBY, nearby_latitude: -27.47, nearby_longitude: 153.03 });
  assert.ok(outside.errors.some((e) => e.code === 'outside_area'));
  assert.ok(
    normalizeConfig({ ...NEARBY, nearby_radius_km: 51 }).errors.some((e) => e.code === 'radius'),
  );
  // The coordinates never reach the errors.
  assert.ok(!JSON.stringify(outside.errors).includes('153'));
});

test('refresh: whole hours from 1 to 24, default 1', () => {
  assert.equal(normalizeConfig(BASE).refreshHours, 1);
  assert.equal(normalizeConfig({ ...BASE, refresh_hours: '6' }).refreshHours, 6);
  for (const bad of [0, 25, 1.5, 'abc']) {
    const c = normalizeConfig({ ...BASE, refresh_hours: bad });
    assert.equal(c.refreshHours, 1);
    assert.ok(c.errors.some((e) => e.field === 'refresh_hours'));
  }
});
