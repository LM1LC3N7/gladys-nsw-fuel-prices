// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device and
// feature names and the station of the cheapest price (in the language of
// the configuration), the status and the test button (both languages, Gladys
// picks). Times are shown in Sydney time. Station names and addresses stay
// as FuelCheck writes them.
// -----------------------------------------------------------------------------

import { FUEL_NAMES, MONTHLY_BUDGET, MONTHLY_QUOTA, TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    stationDevice: 'Fuel station',
    nearbyDevice: 'Cheapest fuel nearby',
    nearbyStation: 'cheapest station',
  },
  fr: {
    stationDevice: 'Station-service',
    nearbyDevice: 'Carburant le moins cher autour',
    nearbyStation: 'station la moins chère',
  },
};

export function t(language, key) {
  return (TEXTS[language] ?? TEXTS.en)[key] ?? TEXTS.en[key];
}

/** The name of a fuel code ("Unleaded 91"), the code itself when unknown. */
export function fuelLabel(code, language) {
  return FUEL_NAMES[code]?.[language === 'fr' ? 'fr' : 'en'] ?? code;
}

/** A time in Sydney time: "Dec 3, 14:05 Sydney time" / "3 déc., 14 h 05 (heure de Sydney)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  const month = Number(parts.month) - 1;
  if (language === 'fr') {
    const months = 'janv.|févr.|mars|avr.|mai|juin|juil.|août|sept.|oct.|nov.|déc.'.split('|');
    return `${Number(parts.day)} ${months[month]}, ${parts.hour} h ${parts.minute} (heure de Sydney)`;
  }
  const months = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec'.split('|');
  return `${months[month]} ${Number(parts.day)}, ${parts.hour}:${parts.minute} Sydney time`;
}

const ERRORS = {
  required: { en: 'is required', fr: 'est obligatoire' },
  not_a_number: { en: 'is not a number', fr: "n'est pas un nombre" },
  outside_area: {
    en: 'places the center outside New South Wales, the ACT and Tasmania',
    fr: 'place le centre hors de la Nouvelle-Galles du Sud, du Territoire de la capitale australienne et de la Tasmanie',
  },
  radius: { en: 'must be between 1 and 50 km', fr: 'doit être entre 1 et 50 km' },
  refresh: {
    en: 'must be a whole number of hours between 1 and 24 (1 used)',
    fr: "doit être un nombre entier d'heures entre 1 et 24 (1 utilisé)",
  },
  credential_invalid: {
    en: 'cannot be an API.NSW key or secret (8 to 128 characters, no space, no accent, no colon)',
    fr: "ne peut pas être une clé ou un secret d'API.NSW (8 à 128 caractères, sans espace, accent ni deux-points)",
  },
  fuels_invalid: {
    en: 'holds an invalid fuel code (letters and digits, such as E10, U91, DL)',
    fr: 'contient un code de carburant invalide (lettres et chiffres, comme E10, U91, DL)',
  },
  fuels_too_many: { en: 'names more than 6 fuel types', fr: 'nomme plus de 6 carburants' },
  stations_invalid: {
    en: 'holds an invalid station code (a FuelCheck code, or TAS:code for Tasmania)',
    fr: 'contient un code de station invalide (un code FuelCheck, ou TAS:code pour la Tasmanie)',
  },
  stations_too_many: { en: 'names more than 10 stations', fr: 'nomme plus de 10 stations' },
  needs_tasmania: {
    en: 'names a Tasmanian station while the region is New South Wales only (ignored)',
    fr: 'nomme une station de Tasmanie alors que la région est la Nouvelle-Galles du Sud seule (ignorée)',
  },
};

/** "Field stations is invalid" in both languages. */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

const FAILURES = {
  network: { en: 'the Fuel API could not be reached', fr: 'Fuel API injoignable' },
  timeout: { en: 'the Fuel API did not answer in time', fr: "la Fuel API n'a pas répondu à temps" },
  rate: {
    en: 'API.NSW asked to slow down (429)',
    fr: 'API.NSW demande de ralentir (429)',
  },
  server: { en: 'Fuel API server error', fr: 'erreur du serveur de la Fuel API' },
  http: { en: 'unexpected answer from the Fuel API', fr: 'réponse inattendue de la Fuel API' },
  auth: {
    en: 'the Fuel API refused a token it had just given (not a refusal of the key)',
    fr: "la Fuel API a refusé un jeton qu'elle venait de donner (pas un refus de la clé)",
  },
  format: { en: 'Fuel API answer not readable', fr: 'réponse de la Fuel API illisible' },
  too_big: { en: 'Fuel API answer too large', fr: 'réponse de la Fuel API trop grande' },
  empty: {
    en: 'the Fuel API sends no price at all (most likely an outage of the source), nothing published',
    fr: 'la Fuel API ne donne aucun prix (sans doute une panne de la source), rien publié',
  },
  budget: {
    en: 'monthly call budget used up',
    fr: "budget mensuel d'appels épuisé",
  },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full = status && !['rate', 'auth'].includes(kind) ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of the Fuel API comes shortly.',
    fr: 'Démarrage : la première lecture de la Fuel API arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  nothingFollowed: {
    en: 'Nothing to follow: enter station codes, or the center of the "cheapest nearby" circle.',
    fr: 'Rien à suivre : saisissez des codes de stations, ou le centre du cercle « le moins cher autour ».',
  },
  noKey: {
    en: 'No API key or secret: subscribe for free to the Fuel API on api.nsw.gov.au and enter both in the configuration. Nothing is read without them.',
    fr: "Pas de clé ou de secret d'API : abonnez-vous gratuitement à la Fuel API sur api.nsw.gov.au et saisissez les deux dans la configuration. Rien n'est lu sans eux.",
  },
  keyRefused: {
    en: 'API.NSW refused the API key or secret (invalid_client): nothing is read until they are changed or the test button is pressed (one try per press).',
    fr: "API.NSW a refusé la clé ou le secret d'API (invalid_client) : rien n'est lu tant qu'ils ne sont pas changés ou que le bouton de test n'est pas appuyé (un essai par appui).",
  },
  keyRetry: {
    en: 'The API key and secret are tried again now (one call); the status will tell the result.',
    fr: "La clé et le secret d'API sont réessayés maintenant (un appel) ; l'état dira le résultat.",
  },
  keyRetryBusy: {
    en: 'A try of the API key is already under way; the status will tell the result.',
    fr: "Un essai de la clé d'API est déjà en cours ; l'état dira le résultat.",
  },
  budget: ({ until }) => ({
    en: `${MONTHLY_BUDGET} calls made this month (the free plan allows ${MONTHLY_QUOTA}): reads stopped until ${formatTime(until, 'en')}.`,
    fr: `${MONTHLY_BUDGET} appels faits ce mois-ci (l'offre gratuite en permet ${MONTHLY_QUOTA}) : lectures arrêtées jusqu'au ${formatTime(until, 'fr')}.`,
  }),
  calls: ({ calls }) => ({
    en: `${calls} call(s) counted this month (budget ${MONTHLY_BUDGET} of the ${MONTHLY_QUOTA} of the free plan).`,
    fr: `${calls} appel(s) comptés ce mois-ci (budget ${MONTHLY_BUDGET} sur les ${MONTHLY_QUOTA} de l'offre gratuite).`,
  }),
};
