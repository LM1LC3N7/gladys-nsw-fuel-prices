// -----------------------------------------------------------------------------
// The configuration filled in by the user, read strictly: an empty field is
// absent (never 0), a number is a plain decimal, a refused field is named in
// the status, never echoed back (the nearby center is the user's home, kept out
// of logs and status). The key and the secret are checked for their shape
// only and never echoed either.
// -----------------------------------------------------------------------------

import {
  AREA_ENVELOPE,
  FUELS_DEFAULT,
  FUELS_MAX,
  KEY_MAX,
  KEY_MIN,
  RADIUS_DEFAULT,
  RADIUS_MAX,
  RADIUS_MIN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  REGIONS,
  REGION_DEFAULT,
  STATES,
  STATIONS_MAX,
} from './constants.js';

export const LANGUAGES = ['en', 'fr'];

// Any control character (C0, DEL, C1): never in a code, a name or a header.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * A number typed by the user: `null` when blank, `NaN` when not a plain
 * decimal (`Number('')` is 0, `Number('1e3')` 1000: both refused here).
 */
export function readNumber(value) {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  return /^[-+]?\d{1,4}(\.\d{1,12})?$/.test(text) ? Number(text) : NaN;
}

/**
 * A credential (API key or secret): `{ value }`, `{ value: null }` when blank,
 * `{ error }` when it cannot be one (spaces inside, control or non-ASCII
 * characters, length; a ":" would break the Basic header).
 */
export function readCredential(value) {
  if (isBlank(value)) return { value: null };
  if (typeof value !== 'string') return { error: 'credential_invalid' };
  const text = value.trim();
  if (text.length < KEY_MIN || text.length > KEY_MAX || !/^[\x21-\x7e]+$/.test(text)) {
    return { error: 'credential_invalid' };
  }
  if (text.includes(':')) return { error: 'credential_invalid' };
  return { value: text };
}

/** The fuel codes: comma or space separated, upper-cased, unique, bounded. */
export function readFuels(value) {
  if (isBlank(value)) return { fuels: [...FUELS_DEFAULT] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: 'fuels_invalid' };
  const fuels = [];
  for (const part of value.split(/[\s,;]+/)) {
    const code = part.trim().toUpperCase();
    if (!code) continue;
    if (!/^[A-Z0-9]{1,6}$/.test(code)) return { error: 'fuels_invalid' };
    if (!fuels.includes(code)) fuels.push(code);
  }
  if (fuels.length === 0) return { fuels: [...FUELS_DEFAULT] };
  if (fuels.length > FUELS_MAX) return { error: 'fuels_too_many' };
  return { fuels };
}

/**
 * The stations followed: FuelCheck station codes, comma or space separated, a
 * Tasmanian one written `TAS:code` (a bare code is a New South Wales one).
 * Each station is `{ state, code, id }`, `id` being its fixed device id.
 */
export function readStations(value) {
  if (isBlank(value)) return { stations: [] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: 'stations_invalid' };
  const stations = [];
  const seen = new Set();
  for (const part of value.split(/[\s,;]+/)) {
    const text = part.trim();
    if (!text) continue;
    const match = /^(?:([A-Za-z]{2,3}):)?([0-9A-Za-z-]{1,24})$/.exec(text);
    if (!match) return { error: 'stations_invalid' };
    const state = (match[1] ?? 'NSW').toUpperCase();
    if (!STATES.includes(state)) return { error: 'stations_invalid' };
    const code = match[2];
    const id = stationId(state, code);
    if (seen.has(id)) continue;
    seen.add(id);
    stations.push({ state, code, id });
  }
  if (stations.length > STATIONS_MAX) return { error: 'stations_too_many' };
  return { stations };
}

/** The fixed device id of a station: its state and its code, lower case ("nsw-1234"). */
export const stationId = (state, code) => `${state.toLowerCase()}-${String(code).toLowerCase()}`;

function readNearby(source, errors) {
  const lat = readNumber(source.nearby_latitude);
  const lon = readNumber(source.nearby_longitude);
  if (lat === null && lon === null) return null;
  const before = errors.length;
  if (lat === null || lon === null) {
    errors.push({ field: lat === null ? 'nearby_latitude' : 'nearby_longitude', code: 'required' });
  }
  if (Number.isNaN(lat)) errors.push({ field: 'nearby_latitude', code: 'not_a_number' });
  if (Number.isNaN(lon)) errors.push({ field: 'nearby_longitude', code: 'not_a_number' });
  if (errors.length === before) {
    const inside =
      lat >= AREA_ENVELOPE.minLat &&
      lat <= AREA_ENVELOPE.maxLat &&
      lon >= AREA_ENVELOPE.minLon &&
      lon <= AREA_ENVELOPE.maxLon;
    if (!inside) errors.push({ field: 'nearby_latitude', code: 'outside_area' });
  }
  let radius = readNumber(source.nearby_radius_km);
  if (radius === null) radius = RADIUS_DEFAULT;
  if (Number.isNaN(radius) || radius < RADIUS_MIN || radius > RADIUS_MAX) {
    errors.push({ field: 'nearby_radius_km', code: 'radius' });
  }
  if (errors.length > before) return null;
  return { latitude: lat, longitude: lon, radiusKm: radius };
}

/**
 * The configuration the app runs with. `errors` names each refused field
 * (never its value); `key` and `secret` are the credentials or `null`.
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const language = LANGUAGES.includes(source.language) ? source.language : 'en';
  const region = REGIONS.includes(source.region) ? source.region : REGION_DEFAULT;
  const key = readCredential(source.api_key);
  if (key.error) errors.push({ field: 'api_key', code: key.error });
  const secret = readCredential(source.api_secret);
  if (secret.error) errors.push({ field: 'api_secret', code: secret.error });
  let refreshHours = readNumber(source.refresh_hours);
  if (refreshHours === null) refreshHours = REFRESH_DEFAULT;
  if (
    Number.isNaN(refreshHours) ||
    !Number.isInteger(refreshHours) ||
    refreshHours < REFRESH_MIN ||
    refreshHours > REFRESH_MAX
  ) {
    errors.push({ field: 'refresh_hours', code: 'refresh' });
    refreshHours = REFRESH_DEFAULT;
  }
  const fuels = readFuels(source.fuel_types);
  if (fuels.error) errors.push({ field: 'fuel_types', code: fuels.error });
  const read = readStations(source.stations);
  if (read.error) errors.push({ field: 'stations', code: read.error });
  let stations = read.stations ?? [];
  // A Tasmanian station needs the NSW + Tasmania region (the v2 answer).
  if (region === 'nsw' && stations.some((s) => s.state !== 'NSW')) {
    errors.push({ field: 'stations', code: 'needs_tasmania' });
    stations = stations.filter((s) => s.state === 'NSW');
  }
  const nearby = readNearby(source, errors);
  return {
    language,
    region,
    refreshHours,
    key: key.value ?? null,
    secret: secret.value ?? null,
    fuels: fuels.fuels ?? [...FUELS_DEFAULT],
    stations,
    nearby,
    errors,
  };
}
