// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import {
  ACTIONS,
  AREA_ENVELOPE,
  RADIUS_DEFAULT,
  RADIUS_MAX,
  RADIUS_MIN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  REGIONS,
  REGION_DEFAULT,
} from '../src/constants.js';
import { LANGUAGES, normalizeConfig } from '../src/config.js';
import { buildDevices } from '../src/devices.js';
import { NEARBY } from './helpers/setup.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const index = read('index.js');
const dockerfile = read('Dockerfile');
const SEMVER = /^\d+\.\d+\.\d+$/;

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

test('the store basics; one version in the four places, never pinned', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.match(manifest.version, SEMVER);
  assert.equal(
    manifest.docker_image,
    `ghcr.io/lm1lc3n7/gladys-nsw-fuel-prices:${manifest.version}`,
  );
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(lock.name, pkg.name);
  assert.equal(pkg.name, 'gladys-nsw-fuel-prices');
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  assert.match(
    pkg.dependencies['@gladysassistant/integration-sdk'],
    /^\^\d+\.\d+\.\d+$/,
    'never pinned',
  );
  assert.deepEqual(manifest.categories, ['transport']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.gladys_version, '>=5.3.0', 'countries need 5.3.0');
  assert.equal(manifest.keywords, undefined);
  assert.deepEqual(manifest.countries, ['AU']);
  assert.match(
    manifest.cover_image,
    /^https:\/\/raw\.githubusercontent\.com\/LM1LC3N7\/gladys-nsw-fuel-prices\//,
  );
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.equal(manifest.name, 'NSW Fuel Prices (unofficial)');
  assert.match(manifest.description.en, /Unofficial/);
  assert.match(manifest.description.fr, /Non officiel/);
});

test('the cover is an 800 x 534 PNG', () => {
  const png = readFileSync(new URL('../cover.png', import.meta.url));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 800);
  assert.equal(png.readUInt32BE(20), 534);
});

test('every text is in English and French; placeholders too; labels are strings', () => {
  for (const [path, text] of texts(manifest)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang]?.trim(), `${path} needs ${lang}`);
  }
  for (const field of manifest.config_schema) {
    if ('placeholder' in field) assert.equal(typeof field.placeholder, 'object', field.key);
  }
});

test('the configuration matches the code; no key prefixed gladys_; secrets without default', () => {
  const fields = Object.fromEntries(manifest.config_schema.map((f) => [f.key, f]));
  assert.deepEqual(Object.keys(fields), [
    'intro',
    'api_key',
    'api_secret',
    'region',
    'fuel_types',
    'stations',
    'refresh_hours',
    'language',
    'nearby',
    'nearby_latitude',
    'nearby_longitude',
    'nearby_radius_km',
  ]);
  for (const key of Object.keys(fields)) assert.doesNotMatch(key, /^gladys_/i);
  assert.equal(fields.refresh_hours.default, REFRESH_DEFAULT);
  assert.equal(fields.refresh_hours.min, REFRESH_MIN);
  assert.equal(fields.refresh_hours.max, REFRESH_MAX);
  assert.equal(fields.nearby_radius_km.default, RADIUS_DEFAULT);
  assert.equal(fields.nearby_radius_km.min, RADIUS_MIN);
  assert.equal(fields.nearby_radius_km.max, RADIUS_MAX);
  assert.equal(fields.nearby_latitude.min, AREA_ENVELOPE.minLat);
  assert.equal(fields.nearby_latitude.max, AREA_ENVELOPE.maxLat);
  assert.equal(fields.nearby_longitude.min, AREA_ENVELOPE.minLon);
  assert.equal(fields.nearby_longitude.max, AREA_ENVELOPE.maxLon);
  assert.deepEqual(
    fields.language.options.map((o) => o.value),
    LANGUAGES,
  );
  assert.deepEqual(
    fields.region.options.map((o) => o.value),
    REGIONS,
  );
  assert.equal(fields.region.default, REGION_DEFAULT);
  for (const field of manifest.config_schema.filter((f) =>
    ['secret', 'password'].includes(f.type),
  )) {
    assert.equal(field.required, true, field.key);
    assert.ok(!('default' in field), field.key);
    assert.match(field.description.en, /never shown again, sent only to api\.onegov\.nsw\.gov\.au/);
    assert.match(
      field.description.fr,
      /jamais réaffiché, envoyé seulement à api\.onegov\.nsw\.gov\.au/,
    );
  }
  assert.deepEqual(
    manifest.config_schema.filter((f) => f.type === 'secret').map((f) => f.key),
    ['api_key', 'api_secret'],
  );
  for (const link of fields.intro.links) assert.match(link.url, /^https:\/\//);
  const defaults = normalizeConfig({});
  assert.equal(defaults.refreshHours, fields.refresh_hours.default);
  assert.equal(defaults.language, fields.language.default);
  assert.equal(defaults.region, fields.region.default);
  for (const field of manifest.config_schema) {
    for (const option of field.options ?? []) {
      assert.equal(typeof option.label.en, 'string');
      assert.equal(typeof option.label.fr, 'string');
    }
  }
});

test('actions and handlers agree; read-only', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    Object.values(ACTIONS),
  );
  assert.ok(index.includes('onAction(ACTIONS.TEST'));
  assert.ok(index.includes("on('connected'"));
  assert.ok(index.includes('app.connected()'));
  assert.ok(!index.includes('onSetValue'), 'no command: read-only');
  assert.equal(manifest.scene_actions, undefined);
  assert.equal(manifest.scene_triggers, undefined);
  assert.equal(manifest.widgets, undefined);
  for (const file of ['src/fuelapi.js', 'src/app.js']) {
    const code = read(file).replace(/\/\/.*$/gm, '');
    for (const word of ["'POST'", "'PUT'", "'DELETE'", 'Mozilla']) {
      assert.ok(!code.includes(word), `${file}: never ${word}`);
    }
  }
});

test('the published devices follow the core rules (supported_options, NOT NULL columns, units)', async () => {
  const gladys = createFakeGladys({ selector: 'nsw-fuel-prices' });
  const devices = buildDevices(
    gladys,
    normalizeConfig({ ...NEARBY, stations: '1, TAS:2', region: 'nsw_tas' }),
  );
  // The rules of the core, from its clone when it is there.
  const core = new URL('../../../Gladys/server/utils/constants.js', import.meta.url);
  let units = null;
  if (existsSync(core)) {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    units = require(core.pathname).DEVICE_FEATURE_UNITS_BY_CATEGORY;
  }
  assert.equal(devices.length, 3);
  for (const device of devices) {
    for (const feature of device.features) {
      for (const key of ['name', 'min', 'max', 'read_only', 'has_feedback']) {
        assert.ok(
          feature[key] !== undefined && feature[key] !== null,
          `${feature.external_id}.${key}`,
        );
      }
      const options = feature.supported_options ?? [];
      const values = new Set();
      for (const option of options) {
        assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
        assert.equal(typeof option.label, 'string');
        assert.ok(option.label.length > 0 && option.label === option.label.trim());
        assert.ok(Number.isInteger(option.value) || typeof option.value === 'string');
        assert.ok(!values.has(String(option.value)));
        values.add(String(option.value));
      }
      assert.equal(options.length, 0);
      assert.equal(feature.read_only, true);
      if (feature.unit && units)
        assert.ok(units[feature.category].includes(feature.unit), feature.external_id);
    }
  }
});

test('the licenses ship in the image; no name in LICENSE', () => {
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  const license = read('LICENSE');
  assert.match(license, /Apache License\s+Version 2\.0/);
  assert.match(license, /Copyright \[yyyy\] \[name of copyright owner\]/);
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.match(notices, /NSW FuelCheck/);
  assert.match(notices, /API\.NSW/);
});

test('the docs say what the data is not, the source, the key and the quota', () => {
  for (const file of ['docs/en.md', 'README.md']) {
    const text = read(file);
    assert.match(text, /not affiliated with nor endorsed by the NSW Government/i, file);
    assert.match(text, /NSW FuelCheck/, file);
    assert.match(text, /never tested with a real key/i, file);
    assert.match(text, /2 500 calls a month/, file);
  }
  const fr = read('docs/fr.md');
  assert.match(fr, /sans lien avec le gouvernement de Nouvelle-Galles du Sud/i);
  assert.match(fr, /jamais été testée avec une vraie clé/i);
  assert.match(fr, /2 500 appels par mois/);
  const intro = manifest.config_schema[0];
  assert.match(intro.description.en, /Source: NSW FuelCheck, NSW Government/);
  assert.match(intro.description.en, /2 500 calls a month/);
  assert.ok(intro.links.some((l) => l.url === 'https://api.nsw.gov.au/Product/Index/22'));
});
