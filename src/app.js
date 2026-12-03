// -----------------------------------------------------------------------------
// The integration: reads all current prices of NSW FuelCheck (and Tasmania)
// with the Fuel API of API.NSW at the chosen interval, publishes the prices of
// the stations followed and the cheapest price around a center, and tells in
// the status exactly where it stands.
//
// Quota of the free plan (2 500 calls a month, token included):
//   - one grouped read per round: one call for all prices of the region,
//     whatever the number of stations; the token (about 12 hours) is reused
//     until 10 minutes before its end, so about 2 token calls a day;
//   - rounds at the interval (1 hour at least), measured from the start of a
//     round: neither a restart (the time of the last read is in /data, written
//     before the call), nor a reconnection, a new configuration (the prices
//     read in the last 2 hours are used again, without a call), Discovery or
//     the test button reads sooner;
//   - every call is counted in /data, per Sydney calendar month, BEFORE it
//     leaves; past MONTHLY_BUDGET (2 300) no call leaves until the next month;
//   - a 429, a 5xx or another unexpected status pauses every call (bounded,
//     doubled, kept in /data);
//   - credentials refused (`invalid_client` at the token) stop every call,
//     kept in /data as two salted 8-bit fingerprints: no automatic try until
//     they change; the test button tries once per press.
//
// Clocks: the decisions (gap, pause, period, token end) use the monotonic
// clock, read once per decision; the wall clock serves /data (restart), the
// month of the counter, the age of a price and the times shown.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  CACHE_KEEP,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  HOUR,
  MINUTE,
  MONTHLY_BUDGET,
  NEARBY_MAX_AGE,
  PAUSE_429_FIRST,
  PAUSE_5XX_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  PRICE_MAX_AGE,
  REFRESH_MAX,
  REFRESH_MIN,
  REQUEST_GAP,
  SECOND,
  STALE_AFTER,
  TEXT_MAX,
  TOKEN_MARGIN,
  priceKey,
  stationKey,
} from './constants.js';
import { normalizeConfig } from './config.js';
import { buildDevices, nearbyIds, stationIds, stationName } from './devices.js';
import {
  getJson,
  isCredentialRefusal,
  nextSydneyMonth,
  pricesRequest,
  readAllPrices,
  readToken,
  sydneyMonth,
  tokenRequest,
} from './fuelapi.js';
import { distanceKm } from './geo.js';
import { M, configErrors, failure, formatTime, fuelLabel } from './i18n.js';
import { createFileStore } from './store.js';

const SAVE_BOUND = 2 * SECOND;
const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
const isTime = (value) => Number.isFinite(value) && value > 0;
/** The answers that pause every call: 429, 5xx, other unexpected statuses. */
const PAUSING = ['rate', 'server', 'http', 'auth'];
/** /data unreadable at start: read again on its own timer, bounded. */
const RELOAD_EVERY = 10 * SECOND;
const LOAD_BOUND = 2 * SECOND;
/** No timer is ever armed longer than this (a pause and an interval at most). */
const TIMER_MAX = PAUSE_MAX + REFRESH_MAX * HOUR;
const NO_PAUSE = () => ({
  until: null,
  kind: null,
  status: null,
  level429: 0,
  level5xx: 0,
  levelHttp: 0,
});

/** A delay a timer can take: finite, 0 to TIMER_MAX; `fallback` otherwise. */
export const timerDelay = (ms, fallback) =>
  Number.isFinite(ms) ? Math.min(TIMER_MAX, Math.max(0, ms)) : fallback;

/** A price in cents per litre shown in dollars (1.899). */
export const dollars = (cents) => Math.round(cents * 10) / 1000;

export class FuelPricesApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    apiBase,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.apiBase = apiBase;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.pendingRead = null;
    this.abortInflight = null;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;
    this.running = null;
    this.runningGen = null;

    this.lastRequestMono = -Infinity;
    this.inflight = null;
    this.pauseUntilMono = null;
    this.nextDueMono = null;
    this.lastStatus = null;

    /** The token in memory only: `{ value, endMono, print }` (never logged, never in /data). */
    this.token = null;
    /** The last prices read: `{ data, readAt, readMono, region }` (memory only). */
    this.cache = null;
    /** The outcome of the last round: `{ ok, at, mono, failure }`. */
    this.lastRead = null;
    /** What the last publication saw, for the status. */
    this.seen = null;

    /** The full fingerprint of the credentials refused in this process (memory only). */
    this.refusedFull = null;
    this.refused = false;

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = parseState({});

    this.startMono = this.monotonic();
    this.lastAttemptMono = null;
    this.dataTells = null;
    this.saveFailed = false;
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    this.lastStatus = null;
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.gladys.getConfig();
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        await this.setStatus(
          false,
          M.configRetry({ seconds: Math.round(delay / SECOND) }),
          this.gen,
        );
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /** Configurations saved in a row apply one after the other, the last one winning. */
  start(raw) {
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  async stop() {
    this.gen += 1;
    this.cancelTimers();
    this.abortInflight?.abort();
    await this.persist();
  }

  /** Waits for the start, the round and the request in progress (tests). */
  async idle() {
    while (this.starting || this.inflight || this.running) {
      await this.starting;
      await this.inflight;
      await this.running;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(
        () => {
          this.sleeps.delete(entry);
          resolve();
        },
        timerDelay(ms, REQUEST_GAP),
      );
      this.sleeps.add(entry);
    });
  }

  interval() {
    return (this.config?.refreshHours ?? REFRESH_MIN) * HOUR;
  }

  async applyConfig(raw) {
    this.gen += 1;
    const gen = this.gen;
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    await this.load();
    if (gen !== this.gen) return;
    this.armReload();
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    await this.publishDevices(gen);
    if (gen !== this.gen) return;
    this.nextDueMono = null;
    const head = this.configHead();
    if (head) {
      await this.setStatus(false, head, gen);
      return;
    }
    // Credentials refused before are never sent again by themselves: the same
    // ones in this process (full fingerprint in memory), or after a restart
    // the ones whose two salted 8-bit fingerprints /data keeps. Others are tried.
    const print = this.credentialPrint(config);
    const refusalKnown = this.refusedFull !== null || this.persisted.refused !== null;
    if (this.refusedFull !== null) this.refused = this.refusedFull === print;
    else this.refused = this.matchesStoredRefusal(config);
    // A token belongs to the credentials that got it.
    if (this.token && this.token.print !== print) this.token = null;
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    // Prices read lately serve the new configuration at once, without a call.
    const mono = this.monotonic();
    if (
      this.cache &&
      this.cache.region === config.region &&
      mono - this.cache.readMono <= CACHE_KEEP
    ) {
      await this.publishPrices(gen);
      if (gen !== this.gen) return;
    }
    // Due time computed even while refused: a test-button try that works
    // reads the prices only when they are due (never sooner than the interval).
    const wait = this.firstWait();
    this.nextDueMono = this.monotonic() + wait;
    await this.updateStatus(gen);
    if (gen !== this.gen || this.refused) return;
    this.scheduleCycle(wait, gen);
    // Credentials other than the refused ones: the token is tried at once
    // (one call, as the test button); the prices still wait for their time.
    if (refusalKnown && wait > 0 && this.pausedFor() === 0 && this.budgetLeft() > 0) {
      this.startRound(gen, { retry: true }).catch((err) =>
        this.logger.error(`Read failed (${err?.name ?? 'Error'})`),
      );
    }
  }

  /** The message when nothing can be read (no credentials, nothing followed), else `null`. */
  configHead() {
    const config = this.config;
    let head = null;
    if (config.key === null || config.secret === null) head = M.noKey;
    else if (config.stations.length === 0 && !config.nearby) head = M.nothingFollowed;
    if (!head) return null;
    const errors = configErrors(config.errors);
    return { en: `${head.en} ${errors.en}`.trim(), fr: `${head.fr} ${errors.fr}`.trim() };
  }

  /** When the first round of this configuration is due: one clock read for the decision. */
  firstWait() {
    const wall = this.now();
    const mono = this.monotonic();
    const interval = this.interval();
    let wait = 0;
    const last = this.persisted.lastAttemptAt;
    if (this.lastAttemptMono !== null) {
      // A read already ran in this process: its monotonic time decides.
      wait = Math.max(0, this.lastAttemptMono + interval - mono);
    } else if (!this.dataTells) {
      // /data cannot tell the last read (unreadable, not writable, a date in
      // the future): a restart never reads at once.
      wait = Math.max(0, this.startMono + interval - mono);
    } else if (isTime(last)) {
      wait = Math.min(interval, Math.max(0, last + interval - wall));
    }
    const pause = this.persisted.pause;
    if (pause && isTime(pause.until) && pause.until > wall && pause.until - wall <= PAUSE_MAX) {
      const left = pause.until - wall;
      if (this.pauseUntilMono === null || this.pauseUntilMono < mono + left) {
        this.pauseUntilMono = mono + left;
      }
    }
    if (this.pauseUntilMono !== null && this.pauseUntilMono > mono) {
      wait = Math.max(wait, this.pauseUntilMono - mono);
    }
    return wait;
  }

  /** Whether /data tells when the API was last read: readable, no future date, writable. */
  async checkData() {
    const last = this.persisted.lastAttemptAt;
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (isTime(last) && last > this.now()) {
      this.logger.warn('The last read in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      this.dataTells = await this.persist();
      if (!this.dataTells) this.saveFailed = true;
    }
  }

  scheduleCycle(delay, gen) {
    if (gen !== this.gen) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    const interval = this.interval();
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          // A round that throws is never the last one: the next comes at the interval.
          this.logger.error(`Read failed (${err?.name ?? 'Error'}); next read at the interval`);
          if (gen !== this.gen) return;
          this.nextDueMono = this.monotonic() + interval;
          this.scheduleCycle(interval, gen);
        });
      },
      timerDelay(delay, interval),
    );
  }

  /** Reads /data once per process (bounded); an unreadable file is read again every 10 s. */
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    const result = await this.readStore();
    this.storeStatus = result.status;
    if (result.status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
    }
    this.persisted = parseState(result.data ?? {});
  }

  /** One read of /data, never waiting more than LOAD_BOUND for it. */
  async readStore() {
    let timer;
    const late = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve({ status: 'unreadable', data: {} }), LOAD_BOUND);
    });
    try {
      const read =
        typeof this.store.loadAsync === 'function'
          ? this.store.loadAsync()
          : Promise.resolve().then(() => this.store.load());
      // Kept until it settles (even past the bound): never a second read while it hangs.
      const pending = Promise.resolve(read).then(
        () => {},
        () => {},
      );
      this.pendingRead = pending;
      pending.then(() => {
        if (this.pendingRead === pending) this.pendingRead = null;
      });
      return await Promise.race([read, late]);
    } catch {
      return { status: 'unreadable', data: {} };
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * While /data is unreadable, one read every 10 s on its own timer. Once it
   * reads again, what it holds comes back, the highest call count, the latest
   * read and the longest pause winning over memory.
   */
  armReload() {
    if (this.reloadTimer || this.storeStatus !== 'unreadable') return;
    const gen = this.gen;
    this.reloadTimer = this.timers.setTimeout(async () => {
      this.reloadTimer = null;
      if (this.pendingRead) {
        this.pendingRead.then(() => {
          if (gen === this.gen) this.armReload();
        });
        return;
      }
      const result = await this.readStore();
      if (gen !== this.gen) return;
      if (result.status === 'unreadable') {
        this.armReload();
        return;
      }
      const restored = parseState(result.data ?? {});
      const memory = this.persisted;
      if (isTime(memory.lastAttemptAt) && !(restored.lastAttemptAt >= memory.lastAttemptAt)) {
        restored.lastAttemptAt = memory.lastAttemptAt;
      }
      if (memory.pause && !(restored.pause?.until >= (memory.pause.until ?? 0))) {
        restored.pause = memory.pause;
      }
      // The calls of this process add to the month of the file (never fewer).
      if (restored.quota.month === null || memory.quota.month > restored.quota.month) {
        restored.quota = memory.quota;
      } else if (memory.quota.month === restored.quota.month) {
        restored.quota.calls = Math.max(restored.quota.calls, memory.quota.calls);
      }
      // The salt of memory made the refusal of this process: kept with it.
      if (memory.refused) {
        restored.refused = memory.refused;
        restored.salt = memory.salt;
      }
      const wall = this.now();
      const mono = this.monotonic();
      const until = restored.pause?.until;
      if (isTime(until) && until > wall && until - wall <= PAUSE_MAX) {
        if (this.pauseUntilMono === null || this.pauseUntilMono < mono + (until - wall)) {
          this.pauseUntilMono = mono + (until - wall);
        }
      }
      // The last read of the file holds back the first round of this process too.
      if (this.lastAttemptMono === null && isTime(restored.lastAttemptAt) && this.config) {
        const left = restored.lastAttemptAt + this.interval() - wall;
        if (left > 0 && left <= this.interval()) {
          this.nextDueMono = Math.max(this.nextDueMono ?? mono, mono + left);
        }
      }
      if (this.pauseUntilMono !== null && this.nextDueMono !== null) {
        this.nextDueMono = Math.max(this.nextDueMono, this.pauseUntilMono);
      }
      this.storeStatus = result.status;
      this.persisted = restored;
      if (this.refusedFull === null && this.config && this.matchesStoredRefusal(this.config)) {
        this.refused = true;
      }
      this.logger.info('The state file of /data reads again');
      const saved = await this.persist();
      if (gen !== this.gen) return;
      if (saved) {
        this.dataTells = true;
        this.saveFailed = false;
      }
      await this.updateStatus(gen);
    }, RELOAD_EVERY);
  }

  /** A salted fingerprint of the credentials (hex), labelled; never the credentials. */
  credentialPrint(config, label = 'full') {
    return createHash('sha256')
      .update(JSON.stringify([label, this.persisted.salt, config.key, config.secret]))
      .digest('hex');
  }

  /** Whether /data refuses these credentials: both 8-bit fingerprints match. */
  matchesStoredRefusal(config) {
    const stored = this.persisted.refused;
    if (!stored || config.key === null || config.secret === null) return false;
    return (
      stored.a === this.credentialPrint(config, 'a').slice(0, 2) &&
      stored.b === this.credentialPrint(config, 'b').slice(0, 2)
    );
  }

  /** Saves /data without ever waiting more than SAVE_BOUND for it. */
  async persist() {
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    try {
      const outcome = await Promise.race([
        Promise.resolve(this.store.save(this.persisted)).then(() => 'saved'),
        bound,
      ]);
      if (outcome === 'late') this.logger.warn('Saving /data is slow: going on without waiting');
      return outcome === 'saved';
    } catch (err) {
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Discovery, actions ----------------------------------------------------

  async publishDevices(gen = this.gen) {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    try {
      if (gen !== this.gen) return;
      const names = new Map(Object.entries(this.persisted.names));
      await this.gladys.publishDiscoveredDevices(buildDevices(this.gladys, config, names));
    } catch (err) {
      this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`);
    }
  }

  /** Discovery: the stations of the configuration, never a call. */
  scan() {
    return this.publishDevices();
  }

  /**
   * The test button: where things stand; it never reads, except once per
   * press while the credentials are refused (in the background, paced, never
   * during a pause nor past the budget). It answers at once.
   */
  testConnection() {
    const config = this.config;
    if (this.refused && config && !this.configHead() && this.pausedFor() === 0) {
      if (this.running) return M.keyRetryBusy;
      if (this.budgetLeft() <= 0) return this.composeStatus().message;
      const gen = this.gen;
      this.logger.info('Test button: the refused credentials are tried once');
      this.startRound(gen, { retry: true }).catch((err) =>
        this.logger.error(`Read failed (${err?.name ?? 'Error'})`),
      );
      return M.keyRetry;
    }
    return this.composeStatus().message;
  }

  // --- Quota -----------------------------------------------------------------

  /** The calls left this Sydney month; a new month starts the count again. */
  budgetLeft(wall = this.now()) {
    const month = sydneyMonth(wall);
    if (this.persisted.quota.month === null) this.persisted.quota.month = month;
    // A clock gone back never resets the count; only a later month does.
    if (month > this.persisted.quota.month) this.persisted.quota = { month, calls: 0 };
    return MONTHLY_BUDGET - this.persisted.quota.calls;
  }

  /** Counts a call before it leaves (kept in /data); `false` past the budget. */
  async countCall() {
    if (this.budgetLeft() <= 0) return false;
    this.persisted.quota.calls += 1;
    await this.persist();
    return true;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen || this.refused) return;
    // Never a round before it is due nor during a pause: armed again for what is left.
    const mono0 = this.monotonic();
    const left = Math.max(this.pausedFor(mono0), (this.nextDueMono ?? mono0) - mono0);
    if (left > 0) {
      this.nextDueMono = mono0 + left;
      this.scheduleCycle(left + 5, gen);
      return;
    }
    await this.startRound(gen);
  }

  startRound(gen, options) {
    if (this.running && this.runningGen === gen) return this.running;
    const job = this.round(gen, options).finally(() => {
      if (this.running === job) this.running = null;
    });
    this.running = job;
    this.runningGen = gen;
    return job;
  }

  /**
   * One round: the token when needed, then all prices once. A test-button
   * retry of refused credentials reads the prices only when they are due.
   */
  async round(gen, { retry = false } = {}) {
    const config = this.config;
    const wall0 = this.now();
    if (this.budgetLeft(wall0) <= 0) {
      await this.onBudgetSpent(gen, wall0);
      return;
    }
    const mono0 = this.monotonic();
    const due = this.nextDueMono !== null && this.nextDueMono <= mono0;
    let failureResult = null;
    if (!retry) {
      // The time of the attempt is in /data before the first call (the token
      // too): a restart never calls sooner than the interval, even when the
      // token call fails.
      this.lastAttemptMono = mono0;
      this.persisted.lastAttemptAt = wall0;
      const saved = await this.persist();
      this.saveFailed = !saved && this.storeStatus !== 'unreadable';
      if (gen !== this.gen) return;
    }
    const token = await this.ensureToken(gen);
    if (gen !== this.gen) return;
    if (token.refused) {
      await this.onRefused(gen);
      return;
    }
    if (!token.ok) {
      failureResult = token;
      if (!retry) this.nextDueMono = mono0 + this.interval();
    } else if (retry && !due) {
      // The credentials work again; the prices come at their time.
      await this.updateStatus(gen);
      this.scheduleCycle(Math.max(0, this.nextDueMono - this.monotonic()), gen);
      return;
    } else {
      // The period is measured on the prices call: wait the gap after a token first.
      const gapLeft = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (gapLeft > 0) await this.sleep(gapLeft);
      if (gen !== this.gen) return;
      const start = this.monotonic();
      this.lastAttemptMono = start;
      this.nextDueMono = start + this.interval();
      // The time of the read is in /data before the call.
      this.persisted.lastAttemptAt = this.now();
      const saved = await this.persist();
      this.saveFailed = !saved && this.storeStatus !== 'unreadable';
      if (gen !== this.gen) return;
      let answer = await this.readPrices(gen, token);
      // A token kept from before and refused now has ended early: one new
      // token, one more try. A token just given and refused is not renewed.
      if (answer?.kind === 'auth' && !token.fresh) {
        this.token = null;
        const again = await this.ensureToken(gen);
        if (gen !== this.gen) return;
        if (again.refused) {
          await this.onRefused(gen);
          return;
        }
        answer = again.ok ? await this.readPrices(gen, again) : again;
      }
      if (gen !== this.gen) return;
      if (answer?.kind === 'auth') this.token = null;
      if (answer && !answer.ok && PAUSING.includes(answer.kind)) this.startPause(answer);
      if (answer?.ok) {
        const data = readAllPrices(answer.json);
        if (!data) failureResult = { ok: false, kind: 'format', status: 200 };
        else if (data.prices.size === 0) failureResult = { ok: false, kind: 'empty' };
        else {
          // A call answered: the pause and its doubling end.
          this.pauseUntilMono = null;
          this.persisted.pause = null;
          if (data.skipped > 0) this.logger.info(`${data.skipped} item(s) of the answer ignored`);
          this.cache = {
            data,
            readAt: this.now(),
            readMono: this.monotonic(),
            region: config.region,
          };
          this.lastRead = { ok: true, at: this.cache.readAt, mono: this.cache.readMono };
          await this.publishPrices(gen);
          if (gen !== this.gen) return;
        }
      } else failureResult = answer ?? { ok: false, kind: 'budget' };
    }
    if (failureResult) {
      if (!['stopped', 'paused'].includes(failureResult.kind)) {
        this.logger.warn(
          `Read failed (${failureResult.kind}${failureResult.status ? ` ${failureResult.status}` : ''})`,
        );
      }
      this.lastRead = {
        ok: false,
        failure: { kind: failureResult.kind, status: failureResult.status },
        at: this.lastRead?.ok ? this.lastRead.at : (this.lastRead?.at ?? null),
        mono: this.lastRead?.ok ? this.lastRead.mono : (this.lastRead?.mono ?? null),
        lastOk: this.lastRead?.ok ?? this.lastRead?.lastOk ?? false,
      };
    }
    // The next round is armed before /data and the status.
    const mono = this.monotonic();
    if (this.nextDueMono === null || this.nextDueMono < mono)
      this.nextDueMono = mono + this.interval();
    let delay = Math.max(0, this.nextDueMono - mono);
    if (this.pauseUntilMono !== null && this.pauseUntilMono > mono) {
      delay = Math.max(delay, this.pauseUntilMono - mono);
      this.nextDueMono = mono + delay;
    }
    this.scheduleCycle(delay, gen);
    const savedAfter = await this.persist();
    if (this.storeStatus !== 'unreadable') this.saveFailed = this.saveFailed || !savedAfter;
    if (gen !== this.gen) return;
    await this.updateStatus(gen);
  }

  /** Past the budget: nothing leaves until the next Sydney month. */
  async onBudgetSpent(gen, wall) {
    const mono = this.monotonic();
    const until = nextSydneyMonth(wall);
    this.nextDueMono = mono + Math.max(MINUTE, until - wall);
    this.logger.warn('Monthly call budget used up: reads stopped until the next month');
    this.scheduleCycle(this.nextDueMono - mono, gen);
    await this.updateStatus(gen);
  }

  /**
   * A token: the one in memory while it has more than 10 minutes left,
   * otherwise one call. `{ ok, value, fresh }`, `{ refused: true }` or a failure.
   */
  async ensureToken(gen) {
    const config = this.config;
    const print = this.credentialPrint(config);
    const mono = this.monotonic();
    if (this.token && this.token.print === print && this.token.endMono - TOKEN_MARGIN > mono) {
      return { ok: true, value: this.token.value, fresh: false };
    }
    this.token = null;
    const request = tokenRequest(config.key, config.secret, this.apiBase);
    const answer = await this.request(request, gen);
    if (answer === null) return { ok: false, kind: 'stopped' };
    if (!answer.ok) {
      if (isCredentialRefusal(answer)) return { refused: true };
      // A 401 without `invalid_client` is not a refusal: an unexpected answer.
      if (answer.kind === 'auth') answer.kind = 'http';
      if (PAUSING.includes(answer.kind)) this.startPause(answer);
      return answer;
    }
    const token = readToken(answer.json);
    if (!token) return { ok: false, kind: 'format', status: 200 };
    this.onAccepted();
    // The end is counted from the call (the time it took is never added).
    this.token = { value: token.token, endMono: mono + token.lifetime, print };
    return { ok: true, value: token.token, fresh: true };
  }

  async readPrices(gen, token) {
    const config = this.config;
    const request = pricesRequest(config.region, config.key, token.value, this.now(), this.apiBase);
    return this.request(request, gen);
  }

  /** Credentials refused: no more calls, kept in /data, said in the status. */
  async onRefused(gen) {
    this.logger.warn('API.NSW refused the API key or secret (invalid_client): reads stopped');
    if (gen !== this.gen) return;
    this.refusedFull = this.credentialPrint(this.config);
    this.refused = true;
    this.token = null;
    this.persisted.refused = {
      a: this.credentialPrint(this.config, 'a').slice(0, 2),
      b: this.credentialPrint(this.config, 'b').slice(0, 2),
    };
    // The due time stays: a later try that works reads the prices only when due.
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    await this.persist();
    if (gen !== this.gen) return;
    await this.updateStatus(gen);
  }

  /** A token was given: the credentials are good, any refusal kept is lifted. */
  onAccepted() {
    this.refused = false;
    this.refusedFull = null;
    this.persisted.refused = null;
  }

  pausedFor(mono = this.monotonic()) {
    if (this.pauseUntilMono === null) return 0;
    return Math.max(0, this.pauseUntilMono - mono);
  }

  /**
   * One call, when its turn comes: after the one in flight, 2 s after the
   * start of the previous one, never during a pause, counted before it
   * leaves. `null` when stopped meanwhile.
   */
  async request({ url, headers, maxBytes }, gen) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const wait = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      break;
    }
    if (this.pausedFor() > 0) return { ok: false, kind: 'paused' };
    // Reserved before the count is saved: no other call slips in meanwhile.
    this.lastRequestMono = this.monotonic();
    const counting = this.countCall();
    this.inflight = counting.then(
      () => {},
      () => {},
    );
    let counted;
    try {
      counted = await counting;
    } finally {
      this.inflight = null;
    }
    if (!counted) return { ok: false, kind: 'budget' };
    if (gen !== this.gen) return null;
    const abort = new AbortController();
    this.abortInflight = abort;
    const job = getJson(url, headers, {
      fetchImpl: this.fetchImpl,
      timers: this.timers,
      signal: abort.signal,
      maxBytes,
    });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    try {
      return await job;
    } finally {
      this.inflight = null;
    }
  }

  startPause(result) {
    const pause = this.persisted.pause ?? NO_PAUSE();
    let duration;
    if (result.kind === 'rate') {
      pause.level429 = Math.min(pause.level429 + 1, 30);
      duration = PAUSE_429_FIRST * 2 ** (pause.level429 - 1);
    } else if (result.kind === 'server') {
      pause.level5xx = Math.min(pause.level5xx + 1, 30);
      duration = PAUSE_5XX_FIRST * 2 ** (pause.level5xx - 1);
    } else {
      // 401 on a fresh token, 403, 404, a 400 other than invalid_client...
      pause.levelHttp = Math.min(pause.levelHttp + 1, 30);
      duration = PAUSE_5XX_FIRST * 2 ** (pause.levelHttp - 1);
    }
    pause.kind = result.kind;
    pause.status = Number.isInteger(result.status) ? result.status : null;
    if (Number.isFinite(result.retryAfter) && result.retryAfter > duration)
      duration = result.retryAfter;
    duration = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
    const mono = this.monotonic();
    this.pauseUntilMono = Math.max(this.pauseUntilMono ?? 0, mono + duration);
    pause.until = this.now() + (this.pauseUntilMono - mono);
    this.persisted.pause = pause;
  }

  // --- Publication -----------------------------------------------------------

  /**
   * The prices of the cache for the devices created: a value is published
   * when its source time or its value changed since the last one published
   * (kept in /data), never when unknown, never as 0.
   */
  async publishPrices(gen) {
    const config = this.config;
    const { data, readAt } = this.cache;
    const states = [];
    const marks = [];
    const created = new Set((this.gladys.devices ?? []).map((d) => d.external_id));
    const seen = { stations: [], nearby: null, at: readAt };
    const push = (id, state, mark) => {
      if (this.persisted.published[id] === mark) return;
      states.push({ device_feature_external_id: id, ...state });
      marks.push([id, mark]);
    };
    let namesChanged = false;
    for (const station of config.stations) {
      const info = data.stations.get(station.id);
      const fuels = data.prices.get(station.id);
      const ids = stationIds(this.gladys, station.id);
      const row = { station, found: Boolean(info || fuels), name: info?.name || null, missing: [] };
      seen.stations.push(row);
      if (info?.name && this.persisted.names[station.id] !== info.name) {
        this.persisted.names[station.id] = info.name;
        namesChanged = true;
      }
      for (const fuel of config.fuels) {
        const price = fuels?.get(fuel);
        if (!price || readAt - price.updatedAt > PRICE_MAX_AGE) {
          row.missing.push(fuel);
          continue;
        }
        if (!created.has(ids.device)) continue;
        push(
          ids.feature(priceKey(fuel)),
          { state: dollars(price.cents) },
          `${price.cents}@${price.updatedAt}`,
        );
      }
    }
    if (config.nearby) {
      const ids = nearbyIds(this.gladys);
      const best = cheapestNearby(data, config.nearby, config.fuels, readAt);
      seen.nearby = best;
      if (created.has(ids.device)) {
        for (const fuel of config.fuels) {
          const hit = best.get(fuel);
          if (!hit) continue;
          push(
            ids.feature(priceKey(fuel)),
            { state: dollars(hit.cents) },
            `${hit.cents}@${hit.updatedAt}@${hit.id}`,
          );
          const label =
            [hit.station.brand, hit.station.name].filter(Boolean).join(' ') || hit.station.code;
          const where = hit.station.address ? `, ${hit.station.address}` : '';
          const textValue = [...`${label}${where} (${hit.distanceKm.toFixed(1)} km)`]
            .slice(0, TEXT_MAX)
            .join('');
          push(ids.feature(stationKey(fuel)), { text: textValue }, textValue);
        }
      }
    }
    this.seen = seen;
    this.prunePublished();
    if (namesChanged) await this.publishDevices(gen);
    if (gen !== this.gen) return;
    for (let i = 0; i < states.length; i += 100) {
      try {
        await this.gladys.publishStates(states.slice(i, i + 100));
        for (const [id, mark] of marks.slice(i, i + 100)) this.persisted.published[id] = mark;
      } catch (err) {
        this.logger.warn(`Prices not published (${err?.name ?? 'Error'})`);
      }
      if (gen !== this.gen) return;
    }
  }

  /** Forgets the marks of features no longer in the configuration (bounded /data). */
  prunePublished() {
    const keep = new Set();
    for (const device of buildDevices(this.gladys, this.config)) {
      for (const feature of device.features) keep.add(feature.external_id);
    }
    for (const id of Object.keys(this.persisted.published)) {
      if (!keep.has(id)) delete this.persisted.published[id];
    }
    const ids = new Set(this.config.stations.map((s) => s.id));
    for (const id of Object.keys(this.persisted.names)) {
      if (!ids.has(id)) delete this.persisted.names[id];
    }
  }

  // --- Status ----------------------------------------------------------------

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    const head = this.configHead();
    if (head) return { connected: false, message: head };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    const toWall = (m) => wall + (m - mono);
    if (this.refused) push(M.keyRefused.en, M.keyRefused.fr);
    const paused = this.pausedFor(mono);
    if (paused > 0) {
      const kind = this.persisted.pause?.kind ?? 'rate';
      const status = this.persisted.pause?.status ?? null;
      push(
        `${failure(kind, status, 'en')}: calls paused until ${formatTime(wall + paused, 'en')}.`,
        `${failure(kind, status, 'fr')} : appels en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
      );
    }
    if (this.budgetLeft(wall) <= 0) {
      const budget = M.budget({ until: nextSydneyMonth(wall) });
      push(budget.en, budget.fr);
    }
    const read = this.lastRead;
    let fresh = false;
    if (read?.ok) {
      fresh = mono - read.mono <= STALE_AFTER;
      push(
        `Prices read ${formatTime(read.at, 'en')}${fresh ? '' : ' (stale)'}.`,
        `Prix lus ${formatTime(read.at, 'fr')}${fresh ? '' : ' (périmés)'}.`,
      );
    } else if (read) {
      const last = read.lastOk
        ? {
            en: `, last prices ${formatTime(read.at, 'en')}`,
            fr: `, derniers prix ${formatTime(read.at, 'fr')}`,
          }
        : { en: ', no prices yet', fr: ', pas encore de prix' };
      push(
        `${failure(read.failure.kind, read.failure.status, 'en')}${last.en}.`,
        `${failure(read.failure.kind, read.failure.status, 'fr')}${last.fr}.`,
      );
    } else if (this.cache) {
      push(
        `Prices read ${formatTime(this.cache.readAt, 'en')}.`,
        `Prix lus ${formatTime(this.cache.readAt, 'fr')}.`,
      );
    } else push('No read yet.', 'Pas encore de lecture.');
    if (this.seen) {
      for (const row of this.seen.stations) {
        const name = stationName(row.station, row.name, 'en');
        const nameFr = stationName(row.station, row.name, 'fr');
        if (!row.found) {
          push(
            `${name}: not found in FuelCheck (code?).`,
            `${nameFr} : introuvable dans FuelCheck (code ?).`,
          );
        } else if (row.missing.length > 0) {
          const en = row.missing.map((f) => fuelLabel(f, 'en')).join(', ');
          const fr = row.missing.map((f) => fuelLabel(f, 'fr')).join(', ');
          push(
            `${name}: no current price for ${en}.`,
            `${nameFr} : pas de prix actuel pour ${fr}.`,
          );
        }
      }
      if (this.seen.nearby) {
        const none = config.fuels.filter((f) => !this.seen.nearby.has(f));
        if (none.length > 0) {
          push(
            `Nearby: no price within the circle for ${none.map((f) => fuelLabel(f, 'en')).join(', ')}.`,
            `Autour : aucun prix dans le cercle pour ${none.map((f) => fuelLabel(f, 'fr')).join(', ')}.`,
          );
        }
      }
    }
    const calls = M.calls({ calls: this.persisted.quota.calls });
    push(calls.en, calls.fr);
    if (this.nextDueMono !== null && !this.refused) {
      push(
        `Next read ${formatTime(toWall(this.nextDueMono), 'en')}.`,
        `Prochaine lecture ${formatTime(toWall(this.nextDueMono), 'fr')}.`,
      );
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && this.lastAttemptMono === null) {
      push(
        '/data does not tell when the Fuel API was last read: the first read waits one interval after the start.',
        '/data ne dit pas quand la Fuel API a été lue : la première lecture attend un intervalle après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The state could not be written in /data: a restart may read sooner than the interval and miss calls in the count.',
        "L'état n'a pas pu être écrit dans /data : un redémarrage peut lire plus tôt que l'intervalle et oublier des appels dans le compte.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        'The state file of /data is unreadable: left untouched, the integration runs from memory.',
        "Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire.",
      );
    }
    const message = {};
    for (const lang of LANGS)
      message[lang] = [...lines[lang].join(' ')].slice(0, STATUS_MAX).join('');
    return { connected: Boolean(read?.ok) && fresh && !this.refused, message };
  }

  async updateStatus(gen) {
    const { connected, message } = this.composeStatus();
    await this.setStatus(connected, message, gen);
  }

  async setStatus(connected, message, gen) {
    if (gen !== this.gen) return;
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    try {
      await this.gladys.setConnectionStatus(connected, message);
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Status not published (${err?.name ?? 'Error'})`);
    }
  }
}

/**
 * The cheapest price of each fuel within the circle, among prices updated
 * within NEARBY_MAX_AGE; a tie goes to the nearest station. A Map fuel ->
 * `{ cents, updatedAt, id, station, distanceKm }`.
 */
export function cheapestNearby(data, nearby, fuels, at) {
  const best = new Map();
  for (const [id, station] of data.stations) {
    if (station.latitude === null || station.longitude === null) continue;
    const d = distanceKm(nearby.latitude, nearby.longitude, station.latitude, station.longitude);
    if (d > nearby.radiusKm) continue;
    const prices = data.prices.get(id);
    if (!prices) continue;
    for (const fuel of fuels) {
      const price = prices.get(fuel);
      if (!price || at - price.updatedAt > NEARBY_MAX_AGE) continue;
      const before = best.get(fuel);
      if (
        !before ||
        price.cents < before.cents ||
        (price.cents === before.cents && d < before.distanceKm)
      ) {
        best.set(fuel, { ...price, id, station, distanceKm: d });
      }
    }
  }
  return best;
}

/** The state of /data read strictly: anything unexpected is left out. */
export function parseState(data) {
  const persisted = {
    pause: null,
    refused: null,
    quota: { month: '0000-00', calls: 0 },
    names: Object.create(null),
    published: Object.create(null),
  };
  if (isTime(data.lastAttemptAt)) persisted.lastAttemptAt = data.lastAttemptAt;
  if (data.pause && typeof data.pause === 'object') {
    const level = (n) => (Number.isInteger(n) && n >= 0 && n <= 30 ? n : 0);
    persisted.pause = {
      until: isTime(data.pause.until) ? data.pause.until : null,
      kind: PAUSING.includes(data.pause.kind) ? data.pause.kind : 'rate',
      status:
        Number.isInteger(data.pause.status) && data.pause.status >= 100 && data.pause.status <= 599
          ? data.pause.status
          : null,
      level429: level(data.pause.level429),
      level5xx: level(data.pause.level5xx),
      levelHttp: level(data.pause.levelHttp),
    };
  }
  if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) persisted.salt = data.salt;
  else persisted.salt = randomBytes(16).toString('hex');
  // Refused credentials: two 8-bit salted fingerprints, nothing more; without
  // the salt they were made with, they mean nothing and are dropped.
  const r = data.refused;
  if (
    r &&
    typeof r === 'object' &&
    /^[0-9a-f]{2}$/.test(r.a ?? '') &&
    /^[0-9a-f]{2}$/.test(r.b ?? '') &&
    persisted.salt === data.salt
  ) {
    persisted.refused = { a: r.a, b: r.b };
  }
  const q = data.quota;
  if (
    q &&
    typeof q === 'object' &&
    /^\d{4}-\d{2}$/.test(q.month ?? '') &&
    Number.isInteger(q.calls) &&
    q.calls >= 0 &&
    q.calls <= 1_000_000
  ) {
    persisted.quota = { month: q.month, calls: q.calls };
  } else if (q !== undefined) {
    // A count that cannot be read: half the budget is taken as spent in the
    // current month (never a fresh month of calls on a doubt, never a month lost).
    persisted.quota = { month: null, calls: Math.floor(MONTHLY_BUDGET / 2) };
  }
  if (data.names && typeof data.names === 'object') {
    for (const [id, name] of Object.entries(data.names).slice(0, 50)) {
      if (/^[a-z]{3}-[0-9a-z-]{1,24}$/.test(id) && typeof name === 'string' && name.length <= 120) {
        persisted.names[id] = name;
      }
    }
  }
  if (data.published && typeof data.published === 'object') {
    for (const [id, mark] of Object.entries(data.published).slice(0, 500)) {
      if (id.length <= 200 && typeof mark === 'string' && mark.length <= 400) {
        persisted.published[id] = mark;
      }
    }
  }
  return persisted;
}
