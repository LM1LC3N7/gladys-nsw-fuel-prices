// -----------------------------------------------------------------------------
// The Gladys devices, read-only:
//   - one per station followed, id = its state and FuelCheck code
//     (`station:nsw-1234`), fixed forever; one price feature per fuel type;
//   - one "cheapest nearby" device when a center is set (`nearby:1`): per fuel
//     type, the lowest price within the circle and the station that has it.
// Prices are in Australian dollars per litre (per kg for gas, as FuelCheck).
// No `poll_frequency`: the app reads the Fuel API at its own pace.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as C,
  DEVICE_FEATURE_TYPES as T,
  DEVICE_FEATURE_UNITS as U,
} from '@gladysassistant/integration-sdk';
import {
  DEVICE_NEARBY,
  DEVICE_STATION,
  PRICE_FEATURE_MAX,
  PRICE_FEATURE_MIN,
  priceKey,
  stationKey,
} from './constants.js';
import { fuelLabel, t } from './i18n.js';

export const stationIds = (gladys, id) => gladys.externalIds(DEVICE_STATION, id);
export const nearbyIds = (gladys) => gladys.externalIds(DEVICE_NEARBY, '1');

const price = (ids, fuel, language) => ({
  name: `${fuelLabel(fuel, language)} (A$)`,
  external_id: ids.feature(priceKey(fuel)),
  category: C.CURRENCY,
  type: T.CURRENCY.DECIMAL,
  unit: U.DOLLAR,
  min: PRICE_FEATURE_MIN,
  max: PRICE_FEATURE_MAX,
  read_only: true,
  has_feedback: false,
  keep_history: true,
});

/** The name of a station device: the FuelCheck name once read, its code before. */
export function stationName(station, known, language) {
  const name = known?.trim();
  return name
    ? name
    : `${t(language, 'stationDevice')} ${station.state === 'NSW' ? '' : `${station.state} `}${station.code}`;
}

export function buildDevices(gladys, config, names = new Map()) {
  const language = config.language;
  const devices = config.stations.map((station) => {
    const ids = stationIds(gladys, station.id);
    return {
      name: stationName(station, names.get(station.id), language),
      external_id: ids.device,
      params: [
        { name: 'state', value: station.state },
        { name: 'code', value: station.code },
      ],
      features: config.fuels.map((fuel) => price(ids, fuel, language)),
    };
  });
  if (config.nearby) {
    const ids = nearbyIds(gladys);
    devices.push({
      name: t(language, 'nearbyDevice'),
      external_id: ids.device,
      params: [],
      features: config.fuels.flatMap((fuel) => [
        price(ids, fuel, language),
        {
          name: `${fuelLabel(fuel, language)}: ${t(language, 'nearbyStation')}`,
          external_id: ids.feature(stationKey(fuel)),
          category: C.TEXT,
          type: T.TEXT.TEXT,
          // The core columns are NOT NULL; a text has no range (0/0 as the core UI).
          min: 0,
          max: 0,
          read_only: true,
          has_feedback: false,
          keep_history: false,
        },
      ]),
    });
  }
  return devices;
}
