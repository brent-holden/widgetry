// Fetching for the online widgets on the desktop.
//
// GNOME Shell must never block: every request is an asynchronous libsoup
// call with a timeout, replies are read in chunks up to 2 MiB, and
// everything is cancelled when the extension is disabled. Results are cached
// per widget settings by Throttle, so two cards with the same feed share one
// request. onUpdate(type) runs when fresh data arrives.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {
    ALERTS_MIN_INTERVAL, alertError, alertsUrl, parseAlerts, parseCacheHeaders,
    retryAfterSeconds,
} from './alerts.js';
import {isApproved, pluginApprovalId} from './approvals.js';
import {
    arrBase, arrCacheKey, calendarWindow, configuredServices, pollInterval as pollArr,
    providerFor as arrProvider, serverHost as arrHost, serviceSecretBound, serviceSecretName,
    staleLimit as arrStaleLimit,
} from './arr.js';
import {MAX_WIDGETS} from './config.js';
import {getSecret} from './credentials.js';
import {
    DEFAULT_POLL as DOWNLOAD_DEFAULT_POLL, MAX_REPLY as DOWNLOAD_MAX_REPLY,
    clientFor as downloadClient, downloadBase, downloadsCacheKey, staleLimit as downloadStaleLimit, pollInterval as pollDownloads, qbittorrent, qbtStatus, sabnzbd,
} from './downloads.js';
import {
    DOMAIN_CACHE_SECONDS, parseRdap, probeTls, rdapError, rdapUrl,
} from './domains.js';
import {
    GRAFANA_SECRET_NAME, alertsRequest as grafanaAlertsRequest, dashboardsUrl,
    grafanaBase, grafanaCacheKey, healthRequest as grafanaHealthRequest,
    parseAlerts as parseGrafanaAlerts, parseHealth as parseGrafanaHealth,
    serverHost as grafanaHost,
} from './grafana.js';
import {BLOCKED, offline, soupFetch} from './http.js';
import {parseCheckRecord, parseDomainRecord, parseRecords} from './records.js';
import {decodeText} from './io.js';
import {
    ALERTS_MIN_INTERVAL as PROMETHEUS_ALERTS_INTERVAL, MAX_CHECKS as MAX_PROMETHEUS_CHECKS,
    PROMETHEUS_MIN_INTERVAL, alertsCacheKey, staleLimit, alertsRequest as prometheusAlertsRequest, checkCacheKey,
    evaluateSamples, parseAlerts as parsePrometheusAlerts,
    parseQuery as parsePrometheusQuery, prometheusBase,
    queryRequest as prometheusQueryRequest, serverHost as prometheusHost,
} from './prometheus.js';
import {
    MAX_POSTER_BYTES, MAX_POSTERS, POSTER_CACHE_FILES,
    pollInterval, posterCacheKey, posterPath, providerFor, prunePosterCache,
    serverBase, sessionCacheKey, writePoster,
} from './sessions.js';
import {SeriesStore} from './series.js';
import {MAX_LOAD_CHECKS, loadProvider, loadSummary} from './plexload.js';
import {
    HEALTH_MIN_INTERVAL as INFERENCE_HEALTH_INTERVAL, LITELLM_MIN_INTERVAL, METRICS_MIN_INTERVAL,
    MODELS_MAX_AGE, backendChoice, backendIsLitellm, healthRequest as inferenceHealthRequest,
    inferenceBase, litellmProbeRequest, litellmRequest, metricRates, probeVerdict, metricsRequest as inferenceMetricsRequest,
    modelsRequest as inferenceModelsRequest, parseHealth as parseInferenceHealth,
    parseLitellm, parseMetrics as parseInferenceMetrics, parseModels as parseInferenceModels,
    trackAvailability,
} from './inference.js';
import {effectiveSettings, loadPlugin, sourceUrl, textData} from './plugins.js';
import {Providers, Throttle} from './providers.js';
import * as radar from './radar.js';
import {formatFixed} from './stats.js';
import * as sources from './sources.js';
import {
    TIDES_CACHE_SECONDS, TIDES_RETRY_SECONDS, detectDstPolicy, parsePredictions,
    parseStation, predictionError, predictionsUrl, predictionWindow,
    stationMetadataUrl, tideCacheKey,
} from './tides.js';
import {USER_AGENT} from './weather.js';
import {openMeteo} from './weatherproviders.js';

// The HTTP helpers live in lib/http.js; re-export them so existing imports
// (and tests) keep working.
export {
    BLOCKED, offline, redirectTarget, redactBody, redactUrl, soupFetch, soupFetchWithHeaders,
} from './http.js';
export {Notifier} from './notifier.js';

const MIN_INTERVAL = 60;
const MAX_FILE = 1024 * 1024;
const SYNCTHING_CONFIGS = ['.local/state/syncthing/config.xml', '.config/syncthing/config.xml'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const TIMEOUT = 15;
// Every Prometheus check on a full desktop (40 cards x 12 checks).
const MAX_CHECK_KEYS = MAX_WIDGETS * MAX_PROMETHEUS_CHECKS;
// Plus three load series (streams, transcodes, bandwidth) per card, and two
// inference series (active requests, tokens per second) per card.
const MAX_SERIES_KEYS = MAX_CHECK_KEYS + MAX_WIDGETS * 3 + MAX_WIDGETS * 2;

const now = () => GLib.get_real_time() / 1e6;
const failure = code => ({error: code, updated_at: now()});

// Asynchronous existence check, so poster lookups never block the Shell.
function fileExists(path, cancellable = null) {
    return new Promise(resolve => {
        Gio.File.new_for_path(path).query_info_async('standard::type',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable, (file, result) => {
                try {
                    resolve(file.query_info_finish(result).get_file_type() === Gio.FileType.REGULAR);
                } catch (_error) {
                    resolve(false);
                }
            });
    });
}

// Part of a cache key that changes when a secret does (never the secret itself).
const fingerprint = secret => (secret
    ? GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, secret, -1).slice(0, 12) : '-');

function statusError(status) {
    if (status === null)
        return failure('unreachable');
    if (status === 401 || status === 403)
        return failure('auth');
    if (status === 404)
        return failure('not-found');
    if (status === 429)
        return failure('rate-limited');
    return failure('bad-reply');
}

const expandHome = path => (path.startsWith('~/') ? GLib.build_filenamev([GLib.get_home_dir(), path.slice(2)]) : path);

// At most `limit` bytes of a regular file, or null; never blocks the Shell.
export function readLocal(path, {limit = MAX_FILE, cancellable = null} = {}) {
    const file = Gio.File.new_for_path(expandHome(path));
    return new Promise(resolve => {
        file.query_info_async('standard::type,standard::size', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_LOW, cancellable, (source, result) => {
                let info;
                try {
                    info = source.query_info_finish(result);
                } catch (_error) {
                    resolve(null);
                    return;
                }
                if (info.get_file_type() !== Gio.FileType.REGULAR) {
                    resolve(null);
                    return;
                }
                source.read_async(GLib.PRIORITY_LOW, cancellable, (opened, readResult) => {
                    let stream;
                    try {
                        stream = opened.read_finish(readResult);
                    } catch (_error) {
                        resolve(null);
                        return;
                    }
                    stream.read_bytes_async(Math.min(limit, Math.max(1, info.get_size())), GLib.PRIORITY_LOW,
                        cancellable, (input, bytesResult) => {
                            let bytes = null;
                            try {
                                bytes = input.read_bytes_finish(bytesResult).toArray();
                            } catch (_error) {
                                bytes = null;
                            }
                            input.close_async(GLib.PRIORITY_LOW, null, (closing, closed) => {
                                try {
                                    closing.close_finish(closed);
                                } catch (_error) {
                                    // Already closed.
                                }
                            });
                            resolve(bytes);
                        });
                });
            });
    });
}

function modifiedTime(path, cancellable) {
    const file = Gio.File.new_for_path(expandHome(path));
    return new Promise(resolve => {
        file.query_info_async('time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable,
            (source, result) => {
                try {
                    resolve(source.query_info_finish(result).get_modification_date_time()?.to_unix() ?? null);
                } catch (_error) {
                    resolve(null);
                }
            });
    });
}

// Last backup, last attempt and schedule from Déjà Dup's settings, if installed.
export function dejaDupSettings() {
    const source = Gio.SettingsSchemaSource.get_default();
    const schema = source?.lookup('org.gnome.DejaDup', true) ?? null;
    if (!schema)
        return null;
    const settings = new Gio.Settings({settings_schema: schema});
    const key = name => (schema.has_key(name) ? settings.get_value(name).deepUnpack() : null);
    return sources.dejaDupState(key('last-backup'), key('last-run'), key('periodic'), key('periodic-period'));
}

// {unread, total} for one IMAP folder over TLS, or {error}. A minimal
// client: LOGIN, STATUS, LOGOUT, with every step asynchronous.
export async function imapStatus(host, port, username, password, folder, cancellable = null, {tls = true} = {}) {
    if (offline())
        return {error: 'unreachable'};
    if (/[\r\n\0]/.test(username + password + folder))
        return {error: 'auth'};
    const client = new Gio.SocketClient({tls, timeout: TIMEOUT}); // tls is off only in tests
    let connection;
    try {
        connection = await new Promise((resolve, reject) => {
            client.connect_to_host_async(host, port, cancellable, (source, result) => {
                try {
                    resolve(source.connect_to_host_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
        });
    } catch (_error) {
        if (cancellable?.is_cancelled())
            throw _error;
        return {error: 'unreachable'};
    }
    const input = new Gio.DataInputStream({base_stream: connection.get_input_stream(), close_base_stream: false});
    const output = connection.get_output_stream();
    const readLine = () => new Promise((resolve, reject) => {
        input.read_line_async(GLib.PRIORITY_LOW, cancellable, (source, result) => {
            try {
                const [line] = source.read_line_finish_utf8(result);
                if (line === null)
                    reject(new Error('closed'));
                else
                    resolve(line.replace(/\r$/, '').slice(0, 4096));
            } catch (error) {
                reject(error);
            }
        });
    });
    const write = text => new Promise((resolve, reject) => {
        output.write_all_async(new TextEncoder().encode(text), GLib.PRIORITY_LOW, cancellable, (source, result) => {
            try {
                source.write_all_finish(result);
                resolve();
            } catch (error) {
                reject(error);
            }
        });
    });
    // Send a tagged command; resolve [tagged status, untagged lines].
    const command = async (tag, text) => {
        await write(`${tag} ${text}\r\n`);
        const lines = [];
        for (let count = 0; count < 1000; count++) {
            const line = await readLine();
            if (line.startsWith(`${tag} `))
                return [line.slice(tag.length + 1).split(' ')[0].toUpperCase(), lines];
            lines.push(line);
        }
        throw new Error('too many lines');
    };
    try {
        const greeting = await readLine();
        if (!/^\* (OK|PREAUTH)/i.test(greeting))
            return {error: 'bad-reply'};
        const [login] = await command('a1', `LOGIN ${sources.imapQuote(username)} ${sources.imapQuote(password)}`);
        if (login !== 'OK')
            return {error: 'auth'};
        const [status, lines] = await command('a2', `STATUS ${sources.imapQuote(folder)} (MESSAGES UNSEEN)`);
        if (status !== 'OK')
            return {error: 'not-found'};
        const parsed = lines.map(line => sources.parseImapStatus(line)).find(Boolean);
        await command('a3', 'LOGOUT').catch(() => null);
        return parsed ?? {error: 'bad-reply'};
    } catch (error) {
        if (cancellable?.is_cancelled())
            throw error;
        return {error: 'unreachable'};
    } finally {
        connection.close_async(GLib.PRIORITY_LOW, null, (source, result) => {
            try {
                source.close_finish(result);
            } catch (_error) {
                // Already closed.
            }
        });
    }
}

// Only a numeric 2xx is success; null (unreachable) and the BLOCKED symbol
// are not (a Symbol must never reach a numeric comparison).
const ok = status => typeof status === 'number' && status >= 200 && status < 300;

// Data for every type in livecards.js LIVE_TYPES except next_meeting.
// `fetch(url, options)`, `imap(...)` and `secret(id, name, bound)` are
// injectable for tests (soupFetch, imapStatus and getSecret by default).
export class Online {
    constructor(onUpdate, {fetch = null, imap = null, secret = getSecret, weatherProvider = openMeteo,
        command = null, onAlerts = null, onAlert = null, notifyAlerts = null,
        onDomains = null, notifyDomains = null, tlsProbe = null, probe = null} = {}) {
        this._onUpdate = onUpdate;
        // The desktop observes newly active alerts for opt-in notifications;
        // prefs constructs Online without a handler and never notifies.
        this._onAlerts = onAlerts ?? onAlert ?? notifyAlerts;
        // Domain expiry notifications are observed the same way, per widget.
        this._onDomains = onDomains ?? notifyDomains;
        this._tlsProbe = tlsProbe ?? probe ?? probeTls;
        this._secret = secret;
        this._weatherProvider = weatherProvider ?? openMeteo;
        this._piholeSids = new Map();
        this._imap = imap ?? ((...args) => imapStatus(...args, this._cancellable));
        this._throttle = new Throttle();
        this._keys = new Map(); // widget id -> its last cache key, for refresh()
        this._keySets = new Map(); // widget id -> every cache key it used
        this._pluginRefresh = new Map(); // plugin id -> the manifest's shortest refresh
        this._radarImages = new Map(); // radar cache key -> {time, path} of the newest image
        this._posterPaths = new Map(); // poster cache key -> local file path (bounded LRU)
        this._posterPending = new Set(); // poster downloads in flight
        this._posterRunning = false;
        this._posterVersion = 0;
        this._sessionGood = new Map(); // sessions cache key -> last good data
        this._checkGood = new Map(); // prometheus check cache key -> last good evaluation
        this._checkSuccess = new Map(); // prometheus check cache key -> last success time
        this._inferenceState = new Map(); // inference health key -> availability + model identity
        this._inferenceSample = new Map(); // inference metrics key -> previous scrape (for rates)
        this._inferenceGood = new Map(); // inference metrics key -> last good metrics
        this._inferenceProbe = new Map(); // backend base fingerprint -> {verdict, at} (LiteLLM check)
        this._inferenceOutage = new Map(); // inference metrics key -> time an outage was seen
        this._downloadGood = new Map(); // downloads cache key -> last good status
        // downloads cache key -> qBittorrent session cookie. Memory only: never
        // written to disk, a cache key, a result, or a log.
        this._downloadSessions = new Map();
        // downloads cache key -> 'auth' or 'banned' after qBittorrent rejected
        // a sign-in. The same credentials are not tried again (qBittorrent bans
        // an address after a few failures) until the password, user name, or
        // address changes (a new key) or the user refreshes the card.
        this._downloadSignIn = new Map();
        this._arrGood = new Map(); // *arr service cache key -> last good status
        // Bounded in-memory check history, sized for every check on every card
        // so a full desktop never evicts a series before its next sample.
        this._series = new SeriesStore({maxKeys: MAX_SERIES_KEYS});
        this._alertPacing = new Map(); // alert cache key -> total interval from response cache headers
        this._alertObservations = new Map(); // widget id -> last observed fetch/settings
        this._domainObservations = new Map(); // widget id -> last observed domain state
        this._tideStations = new Map(); // NOAA station id -> static station metadata
        this._tideRetry = new Map(); // tide cache key -> earliest transient retry
        this._factor = 1;
        this._cancellable = new Gio.Cancellable();
        this._session = null;
        // Injected in the desktop and prefs as Providers.run; tests pass a fake. The
        // fallback owns a private Providers so a command source is never
        // silently run through anything else.
        this._command = command;
        this._commandProviders = null;
        this._fetch = fetch ?? ((url, options = {}) => {
            this._session ??= new Soup.Session({user_agent: USER_AGENT, timeout: 15});
            return soupFetch(this._session, url, {...options, cancellable: this._cancellable});
        });
    }

    destroy() {
        this._cancellable.cancel();
        this._throttle.destroy();
        this._session?.abort();
        this._session = null;
        this._alertObservations.clear();
        this._domainObservations.clear();
        this._posterPaths.clear();
        this._posterPending.clear();
        this._posterRunning = false;
        this._sessionGood.clear();
        this._checkGood.clear();
        this._checkSuccess.clear();
        this._inferenceState.clear();
        this._inferenceSample.clear();
        this._inferenceGood.clear();
        this._inferenceProbe.clear();
        this._inferenceOutage.clear();
        this._downloadGood.clear();
        this._downloadSessions.clear();
        this._downloadSignIn.clear();
        this._arrGood.clear();
        this._series.clear();
        this._keySets.clear();
        this._tideStations.clear();
        this._tideRetry.clear();
        this._commandProviders?.destroy();
        this._commandProviders = null;
        this._onDomains = null;
        this._tlsProbe = null;
        this._onUpdate = null;
    }

    // The bounded runner for API-2 command sources (no shell, 1 MiB cap).
    _runCommand(argv, timeout) {
        if (this._command)
            return this._command(argv, timeout);
        this._commandProviders ??= new Providers(() => {});
        return this._commandProviders.run(argv, timeout);
    }

    // Multiplies fetch intervals (lib/power.js: on battery).
    setPace(factor) {
        this._factor = Math.max(1, factor);
    }

    // Fetches a widget's data again at its next update. Most widgets have one
    // cache key; the domains card has one per configured RDAP/TLS endpoint, so
    // a manual refresh expires every key the widget has used.
    refresh(widget) {
        const keys = this._keySets.get(widget.id) ?? new Set([this._keys.get(widget.id)]);
        if (!keys.size || keys.has(undefined))
            return;
        for (const key of keys) {
            // A manual refresh must not turn into an early poll when a provider
            // told us the response is still fresh (NWS Cache-Control/Expires).
            const pacing = this._alertPacing.get(key);
            if (pacing && pacing.next_at > now())
                continue;
            if (key.startsWith('tides:'))
                this._tideRetry.delete(key);
            // A manual refresh allows one more qBittorrent sign-in attempt.
            this._downloadSignIn.delete(key);
            this._throttle.expire(key);
        }
    }

    _get(key, widget, producer, minimum = MIN_INTERVAL) {
        if (offline())
            return null;
        this._keys.set(widget.id, key);
        let keys = this._keySets.get(widget.id);
        if (!keys) {
            keys = new Set();
            this._keySets.set(widget.id, keys);
        }
        keys.add(key);
        return this._throttle.get(key, Math.max(minimum, widget.refresh) * this._factor, producer,
            () => this._onUpdate?.(widget.type)) ?? null;
    }

    async _body(url, headers = {}) {
        const [status, body] = await this._fetch(url, {headers});
        return ok(status) ? body : null;
    }

    setAlertHandler(handler) {
        this._onAlerts = typeof handler === 'function' ? handler : null;
        this._alertObservations.clear();
    }

    setDomainHandler(handler) {
        this._onDomains = typeof handler === 'function' ? handler : null;
        this._domainObservations.clear();
    }

    // Observation is deliberately outside the shared fetch producer: every
    // alerts widget sees the same cached response, but applies its own
    // notify/threshold settings and establishes its own baseline. Repeating an
    // unchanged observation is cheap, so a scene refresh does not resync it.
    _observeAlerts(widget, cacheKey, data) {
        if (!this._onAlerts || !Array.isArray(data?.alerts))
            return;
        const signature = JSON.stringify([
            cacheKey,
            data.updated_at ?? null,
            widget.options.notify === true,
            widget.options.notify_severity ?? 'severe',
            data.alerts.map(alert => alert.id).join('|'),
        ]);
        if (this._alertObservations.get(widget.id) === signature)
            return;
        this._alertObservations.set(widget.id, signature);
        try {
            const pending = this._onAlerts(widget, data.alerts);
            pending?.catch?.(() => {});
        } catch (_error) {
            // Notifications are best-effort and never break the card.
        }
    }

    // Domain notifications are opt-in per widget. Observation is cheap and
    // repeated only when the RDAP/TLS result or the thresholds change.
    _observeDomains(widget, data) {
        if (!this._onDomains || !Array.isArray(data?.domains) || !data.domains.length)
            return;
        // A cold cache yields loading placeholders (null). Observing them would
        // create the Notifier scope baseline before any real result exists, so
        // an already-expiring domain would look "new" on the first refresh.
        // Wait until every configured endpoint has a real result; failure
        // objects count as results.
        if (data.domains.some(entry => entry?.rdap === null || entry?.rdap === undefined ||
                entry?.tls === null || entry?.tls === undefined))
            return;
        const signature = JSON.stringify([
            widget.options.notify === true,
            widget.options.warn_days ?? 30,
            widget.options.tls_warn_days ?? 14,
            data.domains.map(entry => [
                entry.host, entry.port, entry.manual_expires ?? '',
                entry.rdap?.expires_at ?? null, entry.rdap?.error ?? null,
                entry.tls?.expires_at ?? null, entry.tls?.error ?? null,
                entry.tls?.validation_errors ?? 0,
            ]),
        ]);
        if (this._domainObservations.get(widget.id) === signature)
            return;
        this._domainObservations.set(widget.id, signature);
        try {
            const pending = this._onDomains(widget, data.domains);
            pending?.catch?.(() => {});
        } catch (_error) {
            // Notifications are best-effort and never break the card.
        }
    }

    data(widget) {
        const method = this[`_${widget.type}`];
        return method ? method.call(this, widget, widget.options) : null;
    }

    _stocks(widget, options) {
        const symbols = options.symbols;
        if (!symbols.length)
            return null;
        return this._get(`stocks:${JSON.stringify(symbols)}`, widget, async () => {
            const quotes = [];
            for (const symbol of symbols) {
                const body = await this._body(sources.stockUrl(symbol));
                quotes.push(body !== null ? sources.parseStock(body) : null);
            }
            return {quotes, updated_at: GLib.get_real_time() / 1e6};
        });
    }

    _rss(widget, options) {
        const {feeds, count} = options;
        if (!feeds.length)
            return null;
        return this._get(`rss:${JSON.stringify(feeds)}:${count}`, widget, async () => {
            const parsed = [];
            for (const url of feeds) {
                const body = await this._body(url,
                    {Accept: 'application/rss+xml, application/atom+xml, text/xml;q=0.9'});
                parsed.push(body !== null ? sources.parseFeed(body) : null);
            }
            return {
                items: sources.mergeFeeds(parsed, count),
                failed: parsed.filter(feed => feed === null).length,
                updated_at: GLib.get_real_time() / 1e6,
            };
        });
    }

    _server_status(widget, options) {
        const urls = options.urls;
        if (!urls.length)
            return null;
        return this._get(`server_status:${JSON.stringify(urls)}`, widget, async () => {
            const results = [];
            for (const url of urls) {
                const started = GLib.get_monotonic_time();
                const [status] = await this._fetch(url, {headers: {Accept: '*/*'}});
                const elapsed = (GLib.get_monotonic_time() - started) / 1000;
                results.push({
                    status, ms: status !== null ? elapsed : null,
                    error: status !== null ? '' : 'No response',
                });
            }
            return {results, updated_at: GLib.get_real_time() / 1e6};
        }, 30);
    }

    _air_quality(widget, options) {
        if (options.latitude === null)
            return null;
        const provider = this._weatherProvider;
        const url = provider.airQualityUrl(options.latitude, options.longitude);
        return this._get(`air_quality:${url}`, widget,
            async () => provider.parseAirQuality(await this._body(url)), 600);
    }

    _alerts(widget, options) {
        const {latitude, longitude} = options;
        if (typeof latitude !== 'number' || typeof longitude !== 'number')
            return null;
        if (offline())
            return {...failure('offline'), cache: {interval: ALERTS_MIN_INTERVAL}};
        const point = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
        // The throttle key is an in-memory fingerprint, not a coordinate
        // filename; the request itself is the only place coordinates go.
        const key = `alerts:${fingerprint(point)}`;
        const url = alertsUrl(latitude, longitude);
        const interval = this._alertPacing.get(key)?.interval ?? ALERTS_MIN_INTERVAL;
        const data = this._get(key, widget, async () => {
            const started = now();
            const [status, body, response] = await this._fetch(url, {
                headers: {Accept: 'application/geo+json', 'User-Agent': USER_AGENT},
                includeHeaders: true,
            });
            const received = now();
            if (!ok(status)) {
                const error = alertError(status, body ? decodeText(body) : null);
                const retry = retryAfterSeconds(response, received);
                const wait = Math.max(ALERTS_MIN_INTERVAL, retry ?? 0);
                // Throttle intervals start when the request starts; include
                // the elapsed request time so we never poll before Retry-After.
                const throttle = Math.ceil(wait + (received - started));
                this._alertPacing.set(key, {interval: throttle, next_at: received + wait});
                return {
                    ...failure(error), updated_at: received,
                    cache: {interval: wait, retry_at: received + wait, retry_after: retry},
                };
            }
            const parsed = parseAlerts(body, received);
            if (parsed === null) {
                this._alertPacing.set(key, {
                    interval: Math.ceil(ALERTS_MIN_INTERVAL + (received - started)),
                    next_at: received + ALERTS_MIN_INTERVAL,
                });
                return {
                    ...failure('bad-reply'), updated_at: received,
                    cache: {interval: ALERTS_MIN_INTERVAL, retry_at: received + ALERTS_MIN_INTERVAL},
                };
            }
            const cache = parseCacheHeaders(response, received);
            const wait = Math.max(ALERTS_MIN_INTERVAL, cache.ttl ?? 0);
            const throttle = Math.ceil(wait + (received - started));
            this._alertPacing.set(key, {interval: throttle, next_at: received + wait});
            return {
                alerts: parsed, updated_at: received,
                cache: {...cache, interval: wait, started_at: started},
            };
        }, interval);
        this._observeAlerts(widget, key, data);
        return data;
    }

    async _tideStation(station) {
        const cached = this._tideStations.get(station);
        if (cached)
            return cached;
        const [status, body] = await this._fetch(stationMetadataUrl(station));
        if (!ok(status))
            return null;
        const parsed = parseStation(body);
        if (parsed)
            this._tideStations.set(station, parsed);
        return parsed;
    }

    _tideFailure(code) {
        return {
            ...failure(code), updated_at: now(),
            cache: {interval: TIDES_CACHE_SECONDS, daily: true},
        };
    }

    // Successful predictions are cached for the day, but a transient failure
    // must not be: retry it after TIDES_RETRY_SECONDS while keeping the daily
    // throttle for good data.
    _tideData(key, widget, producer) {
        const cached = this._get(key, widget, producer, TIDES_CACHE_SECONDS);
        if (cached?.error) {
            const moment = now();
            const retryAt = this._tideRetry.get(key) ?? 0;
            if (moment >= retryAt) {
                this._tideRetry.set(key, moment + TIDES_RETRY_SECONDS);
                this._throttle.expire(key);
                return this._get(key, widget, producer, TIDES_CACHE_SECONDS);
            }
        } else if (cached) {
            this._tideRetry.delete(key);
        }
        return cached;
    }

    // Fallback when station metadata is unavailable: GMT predictions with a
    // UTC display zone. Valid predictions still render.
    async _tideGmt(station, common) {
        const [hiloReply, hourlyReply] = await Promise.all([
            this._fetch(predictionsUrl(station, {...common, timeZone: 'gmt', interval: 'hilo'})),
            this._fetch(predictionsUrl(station, {...common, timeZone: 'gmt', interval: 'h'})),
        ]);
        const [status, body] = hiloReply;
        // CO-OPS reports unknown stations and missing products in an error
        // body, sometimes with HTTP 400/404, so read it before the status.
        const error = predictionError(body);
        if (error)
            return this._tideFailure(error);
        if (!ok(status)) {
            const code = status === null ? 'unreachable'
                : status === 404 ? 'no-station'
                    : status === 429 ? 'rate-limited'
                        : status >= 500 ? 'provider-error' : 'bad-reply';
            return this._tideFailure(code);
        }
        const events = parsePredictions(body);
        if (events === null)
            return this._tideFailure('bad-reply');
        if (!events.length)
            return this._tideFailure('no-data');
        let hourly = [];
        if (ok(hourlyReply?.[0])) {
            const parsed = parsePredictions(hourlyReply[1]);
            if (Array.isArray(parsed))
                hourly = parsed;
        }
        const fallbackStation = {
            id: station, name: `Station ${station}`, state: '',
            latitude: null, longitude: null, timeZone: 'UTC',
            utcOffsetHours: 0, observesDst: false, dstPolicy: 'none',
            dstDeltaSeconds: 0, fallback: true,
        };
        return {
            station: fallbackStation,
            events,
            hourly,
            units: common.units,
            datum: common.datum,
            updated_at: now(),
            cache: {interval: TIDES_CACHE_SECONDS, daily: true},
        };
    }

    _tides(widget, options) {
        const station = typeof options.station === 'string' ? options.station.trim() : '';
        if (!station)
            return null;
        if (offline()) {
            return {
                ...failure('offline'),
                cache: {interval: TIDES_CACHE_SECONDS, daily: true},
            };
        }
        const moment = now();
        const day = new Date(moment * 1000).toISOString().slice(0, 10);
        const key = `tides:${tideCacheKey(station, options.tide_units, options.datum, day)}`;
        const producer = async () => {
            const units = options.tide_units === 'metric' ? 'metric' : 'english';
            const datum = options.datum || 'MLLW';
            const window = predictionWindow(moment);
            const common = {units, datum, begin: window.begin, end: window.end};
            try {
                // Metadata is static and shared by every card for the station;
                // predictions are the daily cache entry.
                const stationInfo = await this._tideStation(station);
                if (!stationInfo || stationInfo.fallback)
                    return await this._tideGmt(station, common);
                // lst is local standard time (never DST) and gives an
                // unambiguous epoch. lst_ldt is NOAA's own DST-aware local
                // product; comparing the two reveals whether this station
                // actually observes daylight time, regardless of observedst.
                const [standardReply, daylightReply, hourlyReply] = await Promise.all([
                    this._fetch(predictionsUrl(station, {
                        ...common, timeZone: 'lst', interval: 'hilo',
                    })),
                    this._fetch(predictionsUrl(station, {
                        ...common, timeZone: 'lst_ldt', interval: 'hilo',
                    })),
                    this._fetch(predictionsUrl(station, {
                        ...common, timeZone: 'lst', interval: 'h',
                    })),
                ]);
                const [status, body] = standardReply;
                const error = predictionError(body);
                if (error)
                    return this._tideFailure(error);
                if (!ok(status)) {
                    const code = status === null ? 'unreachable'
                        : status === 404 ? 'no-station'
                            : status === 429 ? 'rate-limited'
                                : status >= 500 ? 'provider-error' : 'bad-reply';
                    return this._tideFailure(code);
                }
                const events = parsePredictions(body, {timeZone: 'lst', station: stationInfo});
                if (events === null)
                    return this._tideFailure('bad-reply');
                if (!events.length)
                    return this._tideFailure('no-data');
                let dstPolicy = stationInfo.dstPolicy ?? 'none';
                let dstDeltaSeconds = stationInfo.dstDeltaSeconds ?? 3600;
                if (ok(daylightReply?.[0])) {
                    const daylightEvents = parsePredictions(daylightReply[1]);
                    const detection = detectDstPolicy(events, daylightEvents ?? []);
                    if (detection.known) {
                        dstPolicy = detection.observesDst ? 'us' : 'none';
                        dstDeltaSeconds = detection.dstDeltaSeconds;
                    }
                }
                const effectiveStation = {
                    ...stationInfo,
                    dstPolicy,
                    dstDeltaSeconds,
                    observesDst: dstPolicy === 'us',
                };
                let hourly = [];
                if (ok(hourlyReply?.[0])) {
                    const parsed = parsePredictions(hourlyReply[1], {
                        timeZone: 'lst', station: effectiveStation,
                    });
                    if (Array.isArray(parsed))
                        hourly = parsed;
                }
                return {
                    station: effectiveStation,
                    events,
                    hourly,
                    units,
                    datum,
                    updated_at: now(),
                    cache: {interval: TIDES_CACHE_SECONDS, daily: true},
                };
            } catch (_error) {
                return this._tideFailure('unreachable');
            }
        };
        return this._tideData(key, widget, producer);
    }

    async _domainRdap(record) {
        const url = rdapUrl(record.host);
        try {
            const [status, body] = await this._fetch(url, {
                headers: {Accept: 'application/rdap+json, application/json'},
            });
            if (!ok(status)) {
                const text = body?.length ? decodeText(body) : null;
                return {
                    ...failure(rdapError(status, text)),
                    rdap_url: url,
                    cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
                };
            }
            const parsed = parseRdap(body);
            if (!parsed) {
                return {
                    ...failure(rdapError(status, body)),
                    rdap_url: url,
                    cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
                };
            }
            return {
                ...parsed,
                error: null,
                rdap_url: url,
                updated_at: now(),
                cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
            };
        } catch (_error) {
            return {
                ...failure('unreachable'),
                rdap_url: url,
                cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
            };
        }
    }

    async _domainTls(record) {
        try {
            const result = await this._tlsProbe(record.host, record.port, {
                cancellable: this._cancellable,
            });
            return {
                ...result,
                updated_at: now(),
                cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
            };
        } catch (_error) {
            return {
                ...failure('unreachable'),
                cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
            };
        }
    }

    // Each domain has independent RDAP and TLS cache entries, so one failing
    // registry or endpoint cannot blank another domain's last good data.
    _domains(widget, options) {
        const records = parseRecords(options.domains, parseDomainRecord);
        if (!records.length)
            return null;
        if (offline()) {
            const entries = records.map(record => ({
                record,
                host: record.host,
                port: record.port,
                name: record.name,
                manual_expires: record.expires,
                rdap: {error: 'offline', updated_at: now()},
                tls: {error: 'offline', updated_at: now()},
            }));
            const data = {
                domains: entries,
                updated_at: now(),
                cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
            };
            this._observeDomains(widget, data);
            return data;
        }
        const entries = records.map(record => {
            const rdap = this._get(`domains:rdap:${rdapUrl(record.host)}`, widget,
                () => this._domainRdap(record), DOMAIN_CACHE_SECONDS);
            const tls = this._get(`domains:tls:${record.host}:${record.port}`, widget,
                () => this._domainTls(record), DOMAIN_CACHE_SECONDS);
            return {
                record,
                host: record.host,
                port: record.port,
                name: record.name,
                manual_expires: record.expires,
                rdap,
                tls,
            };
        });
        const data = {
            domains: entries,
            updated_at: now(),
            cache: {interval: DOMAIN_CACHE_SECONDS, daily: true},
        };
        this._observeDomains(widget, data);
        return data;
    }

    _radar(widget, options) {
        if (options.latitude === null)
            return null;
        const {latitude, longitude, area, basemap} = options;
        const key = `radar:${formatFixed(latitude, 4)},${formatFixed(longitude, 4)}:${area}:${basemap}`;
        return this._get(key, widget, async () => {
            const [status, body] = await this._fetch(sources.RADAR_MAPS_URL);
            if (!ok(status))
                return statusError(status);
            const frame = sources.parseRadarMaps(body);
            if (!frame)
                return failure('bad-reply');
            const previous = this._radarImages.get(key);
            let path = previous?.time === frame.time ? previous.path : null;
            if (!path) {
                path = await radar.compose(frame, latitude, longitude, area, basemap, {
                    fetch: url => this._body(url),
                    read: file => readLocal(file, {limit: 512 * 1024, cancellable: this._cancellable}),
                    cancellable: this._cancellable,
                });
                if (!path)
                    return failure('unreachable');
                if (previous && previous.path !== path)
                    radar.forget(previous.path);
                this._radarImages.set(key, {time: frame.time, path});
            }
            return {path, time: frame.time, updated_at: now()};
        }, 300);
    }

    _sports(widget, options) {
        const url = sources.scoreboardUrl(options.league);
        return this._get(`sports:${url}`, widget, async () => sources.parseScoreboard(await this._body(url)));
    }

    _iss(widget, options) {
        if (options.latitude === null)
            return null;
        return this._get('iss', widget, async () => {
            const iss = await this._body(sources.ISS_URL);
            const kp = await this._body(sources.KP_URL);
            return {iss: iss ? sources.parseIss(iss) : null, kp: kp ? sources.parseKp(kp) : null};
        });
    }

    _stargazing(widget, options) {
        if (options.latitude === null)
            return null;
        const provider = this._weatherProvider;
        const url = provider.cloudsUrl(options.latitude, options.longitude);
        return this._get(`clouds:${url}`, widget, async () => provider.parseClouds(await this._body(url)), 900);
    }

    _transit(widget, options) {
        const {provider, stop} = options;
        if (!stop)
            return null;
        const url = sources.transitUrl(provider, stop);
        return this._get(`transit:${url}`, widget,
            async () => sources.parseTransit(provider, await this._body(url)), 30);
    }

    // -- Account widgets: secrets come from credentials.js, never config.json ------
    _github(widget, options) {
        if (offline())
            return null;
        const token = this._secret(widget.id, 'token', sources.GITHUB_API);
        if (!token)
            return failure('no-token');
        const url = sources.githubUrl(options.participating);
        const headers = {
            Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
        };
        return this._get(`github:${widget.id}:${url}:${fingerprint(token)}`, widget, async () => {
            const [status, body] = await this._fetch(url, {headers});
            if (!ok(status))
                return statusError(status);
            const items = sources.parseGithubNotifications(body);
            return items === null ? failure('bad-reply') : {items, updated_at: now()};
        });
    }

    _home_assistant(widget, options) {
        if (offline())
            return null;
        const {url: base, entities} = options;
        if (!entities.length)
            return null;
        const token = this._secret(widget.id, 'token', base);
        if (!base || !token)
            return failure('no-token');
        const headers = {Authorization: `Bearer ${token}`, Accept: 'application/json'};
        return this._get(`ha:${widget.id}:${base}:${JSON.stringify(entities)}:${fingerprint(token)}`, widget, async () => {
            const states = [];
            for (const entity of entities) {
                const [status, body] = await this._fetch(sources.haStateUrl(base, entity), {headers});
                if (status === null || status === 401 || status === 403)
                    return statusError(status);
                states.push(ok(status) ? sources.parseHaState(body) : null);
            }
            return {states, updated_at: now()};
        }, 10);
    }

    _pihole(widget, options) {
        if (offline())
            return null;
        const base = options.url.replace(/\/+$/, '');
        if (!base)
            return failure('no-token');
        const password = this._secret(widget.id, 'password', options.url);
        const call = path => {
            const sid = this._piholeSids.get(widget.id);
            return this._fetch(`${base}${path}`, {headers: sid ? {'X-FTL-SID': sid} : {}});
        };
        const login = async () => {
            const [status, body] = await this._fetch(`${base}/api/auth`, {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({password: password ?? ''}),
            });
            const sid = ok(status) ? sources.parsePiholeAuth(body) : null;
            if (sid)
                this._piholeSids.set(widget.id, sid);
            return [status, sid];
        };
        return this._get(`pihole:${widget.id}:${base}:${fingerprint(password)}`, widget, async () => {
            let [status, body] = await call('/api/stats/summary');
            if (status === 401) {
                if (!password)
                    return failure('no-token');
                const [loginStatus, sid] = await login();
                if (!sid)
                    return statusError(loginStatus !== 200 ? loginStatus : 401);
                [status, body] = await call('/api/stats/summary');
            }
            if (!ok(status))
                return statusError(status);
            const summary = sources.parsePiholeSummary(body);
            if (summary === null)
                return failure('bad-reply');
            const [blockingStatus, blocking] = await call('/api/dns/blocking');
            return {
                summary, updated_at: now(),
                blocking: ok(blockingStatus) ? sources.parsePiholeBlocking(blocking) : 'unknown',
            };
        }, 30);
    }

    async _syncthingKey(widget, base) {
        const key = this._secret(widget.id, 'api_key', base);
        if (key || !LOCAL_HOSTS.has(sources.hostnameOf(base).toLowerCase()))
            return key;
        for (const relative of SYNCTHING_CONFIGS) {
            // eslint-disable-next-line no-await-in-loop
            const bytes = await readLocal(`~/${relative}`, {cancellable: this._cancellable});
            const found = bytes ? sources.syncthingApiKey(new TextDecoder().decode(bytes)) : null;
            if (found)
                return found;
        }
        return null;
    }

    _syncthing(widget, options) {
        if (offline())
            return null;
        const base = options.url.replace(/\/+$/, '');
        if (!base)
            return failure('no-token');
        // The key may come from Syncthing's own config, so look it up inside
        // the throttled producer rather than on every frame.
        const secret = this._secret(widget.id, 'api_key', options.url);
        return this._get(`syncthing:${widget.id}:${base}:${fingerprint(secret)}`, widget, async () => {
            const key = await this._syncthingKey(widget, options.url);
            if (!key)
                return failure('no-token');
            const get = async path => {
                const [status, body] = await this._fetch(`${base}${path}`, {headers: {'X-API-Key': key}});
                return [status, ok(status) ? body : null];
            };
            const [status, body] = await get('/rest/config/folders');
            const folders = body !== null ? sources.parseSyncthingFolders(body) : null;
            if (folders === null)
                return ok(status) ? failure('bad-reply') : statusError(status);
            for (const folder of folders) {
                if (!folder.paused) {
                    // eslint-disable-next-line no-await-in-loop
                    const [, raw] = await get(`/rest/db/status?folder=${encodeURIComponent(folder.id)}`);
                    folder.status = raw !== null ? sources.parseSyncthingStatus(raw) : null;
                }
            }
            const [, system] = await get('/rest/system/status');
            const myId = sources.parseSyncthingMyId(system);
            const [, raw] = await get('/rest/system/connections');
            const connections = (raw !== null ? sources.parseSyncthingConnections(raw, myId) : null) ?? {};
            return {
                folders, devices: connections.devices ?? 0, connected: connections.connected ?? 0,
                updated_at: now(),
            };
        }, 30);
    }

    _email(widget, options) {
        if (offline())
            return null;
        const {host, port, username} = options;
        const folder = options.folder || 'INBOX';
        if (!host || !username)
            return null;
        const password = this._secret(widget.id, 'password', `${username}|${host}|${port}`);
        if (!password)
            return failure('no-token');
        return this._get(`email:${widget.id}:${username}|${host}|${port}|${folder}:${fingerprint(password)}`,
            widget, async () => ({
                ...await this._imap(host, port, username, password, folder),
                updated_at: now(),
            }), 120);
    }

    _packages(widget, options) {
        if (offline())
            return null;
        const parcels = options.parcels.map(sources.parseParcel).filter(Boolean);
        if (!parcels.length)
            return null;
        const key = this._secret(widget.id, 'api_key', 'https://api.ship24.com');
        if (!key)
            return failure('no-token');
        const headers = {Authorization: `Bearer ${key}`};
        return this._get(`packages:${widget.id}:${JSON.stringify(parcels)}:${fingerprint(key)}`, widget, async () => {
            const results = [];
            for (const [, number] of parcels) {
                // eslint-disable-next-line no-await-in-loop
                const [status, body] = await this._fetch(sources.SHIP24_URL, {
                    method: 'POST', headers, body: JSON.stringify({trackingNumber: number}),
                });
                if (status === null || status === 401 || status === 403)
                    return statusError(status);
                results.push(ok(status) ? sources.parseShip24(body) : null);
            }
            return {parcels: results, updated_at: now()};
        }, 1800);
    }

    // -- Plex / Tautulli now playing -------------------------------------------
    //
    // Both providers share one fetch path and model. The effective poll is
    // clamped to 5-60 seconds regardless of the generic refresh field. The
    // Tautulli key may be in the request URL, but the cache key uses only
    // fingerprints and the request is pinned to the configured host.
    _rememberPoster(key, path) {
        // Map order is LRU order; re-insert on every hit.
        this._posterPaths.delete(key);
        this._posterPaths.set(key, path);
        this._posterVersion++;
        while (this._posterPaths.size > POSTER_CACHE_FILES) {
            const oldest = this._posterPaths.keys().next().value;
            this._posterPaths.delete(oldest);
        }
    }

    // Drops paths whose files were pruned or removed outside Widgetry.
    _forgetMissingPosters() {
        let removed = 0;
        for (const [key, path] of this._posterPaths) {
            if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR)) {
                this._posterPaths.delete(key);
                removed++;
            }
        }
        if (removed)
            this._posterVersion++;
        return removed;
    }

    async _resolvePoster(provider, base, secret, thumb, key) {
        const existing = this._posterPaths.get(key);
        if (existing) {
            if (await fileExists(existing, this._cancellable)) {
                this._posterPaths.delete(key);
                this._posterPaths.set(key, existing);
                return existing;
            }
            this._posterPaths.delete(key);
            this._posterVersion++;
        }
        const candidate = posterPath(provider.id, base, thumb);
        if (await fileExists(candidate, this._cancellable)) {
            this._rememberPoster(key, candidate);
            return candidate;
        }
        if (this._posterPending.has(key))
            return null;
        const request = provider.posterRequest(base, secret, thumb);
        if (!request)
            return null;
        this._posterPending.add(key);
        try {
            const [status, body] = await this._fetch(request.url, {
                headers: request.headers,
                allowedHosts: [sources.hostOf(base)],
            });
            // soupFetch caps replies at 2 MiB and reports the truncated bytes
            // as a normal 200. A body at the cap may be cut off, so never
            // cache it under the permanent poster name.
            if (status === BLOCKED || !ok(status) || !(body?.length > 0) ||
                    body.length >= MAX_POSTER_BYTES)
                return null;
            if (!await writePoster(candidate, body, this._cancellable))
                return null;
            this._rememberPoster(key, candidate);
            return candidate;
        } catch (error) {
            if (this._cancellable.is_cancelled())
                throw error;
            // A missing poster must never fail the session list.
            return null;
        } finally {
            this._posterPending.delete(key);
        }
    }

    // Resolves posters in parallel (bounded by MAX_POSTERS) and returns
    // sessions with art_path. _plex uses the map on the next rebuild; this
    // method is also directly testable.
    async _sessionPosters(provider, base, secret, sessions) {
        const version = this._posterVersion;
        const results = sessions.slice();
        const keys = sessions.map(session => (session.thumb
            ? posterCacheKey(provider.id, base, session.thumb) : null));
        // Validate remembered paths asynchronously; a pruned or externally
        // deleted file must not leave a permanent placeholder.
        const validations = [];
        for (const [index, key] of keys.entries()) {
            if (!key)
                continue;
            const path = this._posterPaths.get(key);
            if (!path)
                continue;
            validations.push(fileExists(path, this._cancellable).then(exists => {
                if (exists) {
                    results[index] = {...sessions[index], art_path: path};
                } else {
                    this._posterPaths.delete(key);
                    this._posterVersion++;
                }
            }));
        }
        await Promise.all(validations);
        const jobs = [];
        let budget = MAX_POSTERS;
        for (const [index, key] of keys.entries()) {
            if (!key || this._posterPaths.has(key) || budget <= 0)
                continue;
            budget--;
            jobs.push(this._resolvePoster(provider, base, secret, sessions[index].thumb, key)
                .then(path => {
                    if (path)
                        results[index] = {...sessions[index], art_path: path};
                }));
        }
        await Promise.all(jobs);
        // Prune at most once per batch, then drop in-memory paths for files
        // that were removed.
        if (this._posterVersion !== version && prunePosterCache())
            this._forgetMissingPosters();
        for (const [index, key] of keys.entries()) {
            if (!key)
                continue;
            const path = this._posterPaths.get(key);
            if (path)
                results[index] = {...sessions[index], art_path: path};
        }
        return results;
    }

    // Starts poster work without delaying the session list. The next rebuild
    // (triggered by onUpdate) attaches the downloaded paths.
    _queuePosters(provider, base, secret, sessions, type) {
        if (this._posterRunning || this._cancellable.is_cancelled() ||
                !sessions.some(session => session.thumb))
            return;
        this._posterRunning = true;
        const version = this._posterVersion;
        this._sessionPosters(provider, base, secret, sessions)
            .then(() => {
                if (this._posterVersion !== version)
                    this._onUpdate?.(type);
            })
            .catch(() => {})
            .finally(() => {
                this._posterRunning = false;
            });
    }

    // The last good sessions survive transient poll failures; auth and
    // configuration errors still replace them immediately.
    _staleSessions(key, code) {
        const previous = this._sessionGood.get(key);
        const transient = ['unreachable', 'offline', 'rate-limited', 'bad-reply'];
        if (!previous || !transient.includes(code)) {
            // An auth/configuration failure must not be papered over by an
            // older good list on a later transient failure.
            this._sessionGood.delete(key);
            return failure(code);
        }
        return {...previous, stale: true, last_error: code};
    }

    _attachPosters(provider, base, sessions, showArt) {
        return sessions.map(session => {
            const rest = {...session};
            delete rest.art_path;
            if (!showArt || !session.thumb)
                return rest;
            const path = this._posterPaths.get(
                posterCacheKey(provider.id, base, session.thumb));
            return path ? {...rest, art_path: path} : rest;
        });
    }

    _plex(widget, options) {
        // Jellyfin and Emby share this fetch path; the widget type only picks
        // the default provider when a hand-edited config omits it.
        const fallback = widget.type === 'jellyfin' ? 'jellyfin' : 'plex';
        const provider = providerFor(options.media_provider ?? fallback);
        const base = serverBase(options.url);
        if (!base)
            return null;
        const binding = `${provider.id}|${options.url}`;
        const secret = this._secret(widget.id, 'token', binding);
        if (offline()) {
            if (!secret)
                return failure('offline');
            const key = `${sessionCacheKey(provider.id, base, secret)}:${widget.id}`;
            const data = this._staleSessions(key, 'offline');
            if (!data || !Array.isArray(data.sessions))
                return data;
            return {
                ...data,
                sessions: this._attachPosters(
                    provider, base, data.sessions, options.show_art !== false),
            };
        }
        if (!secret)
            return failure('no-token');
        const request = provider.request(base, secret);
        const poll = pollInterval(widget.refresh);
        const key = `${sessionCacheKey(provider.id, base, secret)}:${widget.id}`;
        const data = this._get(key, {...widget, refresh: poll}, async () => {
            const [status, body] = await this._fetch(request.url, {
                method: request.method,
                headers: request.headers,
                body: request.body,
                allowedHosts: [sources.hostOf(base)],
            });
            if (status === BLOCKED)
                return this._staleSessions(key, 'blocked');
            if (!ok(status))
                return this._staleSessions(key, statusError(status).error);
            const parsed = provider.parse(body);
            if (parsed === null)
                return this._staleSessions(key, 'bad-reply');
            if (parsed.error)
                return this._staleSessions(key, parsed.error);
            const result = {
                ...parsed,
                sessions: parsed.sessions,
                provider: provider.id,
                link: provider.activityUrl(base),
                updated_at: now(),
            };
            this._sessionGood.set(key, result);
            return result;
        }, poll);
        if (!data || !Array.isArray(data.sessions))
            return data;
        if (options.show_art !== false)
            this._queuePosters(provider, base, secret, data.sessions, widget.type);
        return {
            ...data,
            sessions: this._attachPosters(
                provider, base, data.sessions, options.show_art !== false),
        };
    }

    _jellyfin(widget, options) {
        return this._plex(widget, options);
    }

    // -- Download clients (SABnzbd, qBittorrent) -------------------------------

    // The last good status survives transient failures with a stale marker;
    // authentication and configuration failures replace it at once.
    // Stale data is shown for at most three polls or ten minutes, whichever
    // is longer, so an old speed cannot stay as the headline.
    _staleDownloads(key, code, poll = DOWNLOAD_DEFAULT_POLL) {
        const previous = this._downloadGood.get(key);
        const transient = ['unreachable', 'offline', 'rate-limited', 'bad-reply'];
        const expired = previous && now() - (previous.updated_at ?? 0) > downloadStaleLimit(poll);
        if (!previous || !transient.includes(code) || expired) {
            this._downloadGood.delete(key);
            return failure(code);
        }
        return {...previous, stale: true, last_error: code};
    }

    _downloads(widget, options) {
        const provider = downloadClient(options.download_client);
        const base = downloadBase(options.url);
        if (!base)
            return null;
        const username = provider.id === 'qbittorrent' ? String(options.username ?? '') : '';
        const binding = `${provider.id}|${options.url}`;
        const secret = this._secret(widget.id, 'token', binding);
        const key = downloadsCacheKey(provider.id, base, username, secret);
        if (offline())
            return this._downloadGood.has(key)
                ? this._staleDownloads(key, 'offline', pollDownloads(widget.refresh)) : failure('offline');
        // SABnzbd always needs its API key. qBittorrent may skip sign-in for
        // this computer ("Bypass authentication for clients on localhost" or
        // a whitelisted subnet), so it is tried without a password first.
        if (provider.id === 'sabnzbd' && !secret)
            return failure('no-token');
        const poll = pollDownloads(widget.refresh);
        const fetchOptions = request => ({
            method: request.method,
            headers: request.headers,
            body: request.body,
            ...(request.contentType ? {contentType: request.contentType} : {}),
            allowedHosts: [sources.hostOf(base)],
        });
        const producer = provider.id === 'sabnzbd'
            ? () => this._sabnzbd(key, base, secret, fetchOptions)
            : () => this._qbittorrent(key, base, username, secret, fetchOptions);
        return this._get(key, {...widget, refresh: poll}, async () => {
            const result = await producer();
            if (result.error)
                return this._staleDownloads(key, result.error, poll);
            const data = {...result, link: provider.webUrl(base), updated_at: now()};
            this._remember(this._downloadGood, key, data);
            return data;
        }, poll);
    }

    async _sabnzbd(key, base, apiKey, fetchOptions) {
        const queueRequest = sabnzbd.queueRequest(base, apiKey);
        const [status, body] = await this._fetch(queueRequest.url, fetchOptions(queueRequest));
        if (status === BLOCKED)
            return {error: 'blocked'};
        // Some versions answer a wrong key with 403 and a JSON error body.
        const queue = body?.length ? sabnzbd.parseQueue(body) : null;
        if (queue?.error)
            return queue;
        if (!ok(status))
            return statusError(status);
        if (queue === null)
            return {error: 'bad-reply'};
        // History is optional: a failure keeps the queue and the last good
        // history (if any) rather than blanking the card.
        const historyRequest = sabnzbd.historyRequest(base, apiKey);
        const [historyStatus, historyBody] = await this._fetch(
            historyRequest.url, fetchOptions(historyRequest));
        const history = historyStatus !== BLOCKED && ok(historyStatus)
            ? sabnzbd.parseHistory(historyBody) : null;
        if (history && !history.error) {
            queue.history = history;
            queue.failures = history.failures;
        } else {
            const previous = this._downloadGood.get(key)?.history ?? null;
            queue.history = previous;
            queue.failures = previous?.failures ?? 0;
            queue.history_error = history?.error ??
                (historyStatus === BLOCKED ? 'blocked' : statusError(historyStatus).error);
        }
        return queue;
    }

    async _qbittorrent(key, base, username, password, fetchOptions) {
        const call = request => this._fetch(request.url, fetchOptions(request));
        const cookie = () => this._downloadSessions.get(key) ?? '';
        const signIn = async () => {
            this._downloadSessions.delete(key);
            if (!username && !password)
                return {error: 'no-token'};
            const rejected = this._downloadSignIn.get(key);
            if (rejected)
                return {error: rejected};
            const request = qbittorrent.loginRequest(base, username, password);
            const [status, body, headers] = await this._fetch(request.url,
                {...fetchOptions(request), includeHeaders: true});
            if (status === BLOCKED)
                return {error: 'blocked'};
            const login = qbittorrent.parseLogin(status, body, headers ?? {});
            if (login.cookie) {
                this._downloadSignIn.delete(key);
                this._remember(this._downloadSessions, key, login.cookie);
            } else if (login.error === 'auth' || login.error === 'banned') {
                this._remember(this._downloadSignIn, key, login.error);
            }
            return login;
        };
        let [status, body] = await call(qbittorrent.transferRequest(base, cookie()));
        // qBittorrent answers 403 (401 on some versions) without a valid
        // session: sign in once and retry.
        if (status === 403 || status === 401) {
            const login = await signIn();
            if (login.error)
                return login;
            [status, body] = await call(qbittorrent.transferRequest(base, cookie()));
        }
        if (status === BLOCKED)
            return {error: 'blocked'};
        if (!ok(status))
            return statusError(status);
        const transfer = qbittorrent.parseTransfer(body);
        if (transfer === null)
            return {error: 'bad-reply'};
        // The full list gives exact counts. A list that hit the reply cap
        // was cut off, so fall back to the incomplete torrents only.
        const [listStatus, listBody] = await call(qbittorrent.torrentsRequest(base, cookie(), 'all'));
        const listOk = listStatus !== BLOCKED && ok(listStatus);
        const torrents = listOk && (listBody?.length ?? 0) < DOWNLOAD_MAX_REPLY
            ? qbittorrent.parseTorrents(listBody) : null;
        let listError = '';
        if (!torrents && listOk && (listBody?.length ?? 0) >= DOWNLOAD_MAX_REPLY) {
            listError = 'too-large';
            const [partStatus, partBody] = await call(
                qbittorrent.torrentsRequest(base, cookie(), 'downloading'));
            const part = partStatus !== BLOCKED && ok(partStatus) &&
                (partBody?.length ?? 0) < DOWNLOAD_MAX_REPLY
                ? qbittorrent.parseTorrents(partBody) : null;
            const data = qbtStatus(transfer, part, {partial: true});
            data.list_error = listError;
            return data;
        }
        if (!torrents) {
            if (listStatus === BLOCKED)
                listError = 'blocked';
            else
                listError = listOk ? 'bad-reply' : statusError(listStatus).error;
        }
        const data = qbtStatus(transfer, torrents);
        if (listError)
            data.list_error = listError;
        return data;
    }

    // -- *arr media managers (Sonarr, Radarr) ---------------------------------
    //
    // Each enabled service record is fetched under its own cache key with its
    // own API key (credentials name `api_key:<record id>`, bound to the
    // record's kind and address), pinned to its own host. A failing service
    // yields an error entry for that service only.

    // Transient failures keep the last good status as stale for a bounded
    // time; authentication and configuration failures replace it at once.
    _staleArr(key, code, poll) {
        const previous = this._arrGood.get(key);
        const transient = ['unreachable', 'offline', 'rate-limited', 'bad-reply'];
        const expired = previous && now() - (previous.updated_at ?? 0) > arrStaleLimit(poll);
        if (!previous || !transient.includes(code) || expired) {
            this._arrGood.delete(key);
            return failure(code);
        }
        return {...previous, stale: true, last_error: code};
    }

    _arrService(widget, record, days, poll) {
        const provider = arrProvider(record.kind);
        const base = arrBase(record.url);
        const identity = {id: record.id, kind: record.kind, name: record.name};
        if (!provider || !base)
            return {...identity, ...failure('not-found')};
        const secret = this._secret(widget.id, serviceSecretName(record), serviceSecretBound(record));
        if (!secret)
            return {...identity, ...failure('no-token')};
        const key = arrCacheKey(widget.id, record, secret, days);
        if (offline()) {
            return {...identity, ...(this._arrGood.has(key)
                ? this._staleArr(key, 'offline', poll) : failure('offline'))};
        }
        const fetchOptions = request => ({
            method: request.method,
            headers: request.headers,
            body: request.body,
            allowedHosts: [arrHost(base)],
        });
        const data = this._get(key, {...widget, refresh: poll}, async () => {
            const result = await this._arrFetch(key, provider, base, secret, days, fetchOptions);
            if (result.error)
                return this._staleArr(key, result.error, poll);
            const value = {...result, updated_at: now()};
            this._remember(this._arrGood, key, value);
            return value;
        }, poll);
        // null before the first reply: the model shows this service loading.
        return data === null ? null : {...identity, ...data};
    }

    async _arrFetch(key, provider, base, apiKey, days, fetchOptions) {
        const call = request => this._fetch(request.url, fetchOptions(request));
        // The queue comes first: it decides reachability and whether the
        // key is accepted, so a wrong key costs one request, not three.
        const [status, body] = await call(provider.queueRequest(base, apiKey));
        if (status === BLOCKED)
            return {error: 'blocked'};
        if (!ok(status))
            return statusError(status);
        const queue = provider.parseQueue(body, now());
        if (queue === null)
            return {error: 'bad-reply'};
        // Calendar and health are optional: a failure keeps the queue and the
        // last good part (if any) rather than failing the service.
        const window = calendarWindow(new Date(), days);
        const [[calendarStatus, calendarBody], [healthStatus, healthBody]] = await Promise.all([
            call(provider.calendarRequest(base, apiKey, window)),
            call(provider.healthRequest(base, apiKey)),
        ]);
        const previous = this._arrGood.get(key) ?? null;
        const partError = (code, parsed) => {
            if (code === BLOCKED)
                return 'blocked';
            if (!ok(code))
                return statusError(code).error;
            return parsed === null ? 'bad-reply' : '';
        };
        const upcoming = ok(calendarStatus) ? provider.parseCalendar(calendarBody, window) : null;
        const health = ok(healthStatus) ? provider.parseHealth(healthBody) : null;
        const result = {queue, upcoming: upcoming ?? previous?.upcoming ?? [], health: health ?? previous?.health ?? null};
        const calendarError = partError(calendarStatus, upcoming);
        const healthError = partError(healthStatus, health);
        if (calendarError)
            result.calendar_error = calendarError;
        if (healthError)
            result.health_error = healthError;
        return result;
    }

    _arr(widget, options) {
        const services = configuredServices(options).filter(record => record.enabled);
        if (!services.length)
            return null;
        const days = Math.max(1, Math.min(31, Math.trunc(Number(options.days) || 7)));
        const poll = pollArr(widget.refresh);
        const results = services.map(record => this._arrService(widget, record, days, poll))
            .filter(Boolean);
        return {
            services: results,
            updated_at: now(),
            stale: results.some(result => result.stale),
        };
    }

    // -- Prometheus / Grafana ----------------------------------------------

    // Keeps the last successful evaluation for transient failures (timeout,
    // offline, rate limit, unreadable reply), but only for `limit` seconds
    // after it succeeded; after that the failure itself is shown. Bad PromQL,
    // auth, and redirect policy errors are authoritative and replace it
    // immediately. Every failure keeps the time of the last success.
    _staleCheck(key, code, message = '', limit = staleLimit(MIN_INTERVAL)) {
        const previous = this._checkGood.get(key);
        const lastSuccess = this._checkSuccess.get(key) ?? null;
        const transient = ['unreachable', 'offline', 'rate-limited', 'bad-reply', 'timeout'];
        if (!transient.includes(code))
            this._checkGood.delete(key);
        const at = now();
        if (!previous || !transient.includes(code) ||
                at - (previous.last_success ?? 0) > limit)
            return {error: code, message, updated_at: at, last_success: lastSuccess};
        return {
            ...previous,
            stale: true,
            stale_until: previous.last_success + limit,
            last_error: code,
            message,
            last_attempt: at,
        };
    }

    // Edited checks leave old keys behind; keep a map bounded.
    _remember(map, key, value) {
        map.delete(key);
        map.set(key, value);
        while (map.size > MAX_CHECK_KEYS)
            map.delete(map.keys().next().value);
    }

    _prometheusCheck(widget, base, record) {
        const key = checkCacheKey(widget.id, base, record);
        const limit = staleLimit(widget.refresh * this._factor);
        const request = prometheusQueryRequest(base, record.query);
        const data = this._get(key, widget, async () => {
            const [status, body] = await this._fetch(request.url, {
                method: request.method,
                headers: request.headers,
                body: request.body,
                allowedHosts: [prometheusHost(base)],
            });
            if (status === BLOCKED)
                return this._staleCheck(key, 'blocked', '', limit);
            if (status === null)
                return this._staleCheck(key, 'unreachable', '', limit);
            const parsed = parsePrometheusQuery(body);
            if (!ok(status)) {
                if (parsed?.error)
                    return this._staleCheck(key, parsed.error, parsed.message, limit);
                return this._staleCheck(key, statusError(status).error, '', limit);
            }
            if (parsed === null)
                return this._staleCheck(key, 'bad-reply', '', limit);
            if (parsed.error)
                return this._staleCheck(key, parsed.error, parsed.message, limit);
            const evaluated = evaluateSamples(parsed.samples, record);
            const at = now();
            const result = {
                ...evaluated,
                resultType: parsed.resultType,
                updated_at: at,
                last_success: at,
                stale: false,
            };
            if (typeof evaluated.value === 'number' && Number.isFinite(evaluated.value))
                this._series.push(key, evaluated.value, at);
            this._remember(this._checkGood, key, result);
            this._remember(this._checkSuccess, key, at);
            return result;
        }, PROMETHEUS_MIN_INTERVAL);
        // _get returns null while offline or before the first reply. Offline
        // may keep the last good evaluation as stale; a cold check is loading.
        let result;
        if (data === null && offline())
            result = this._staleCheck(key, 'offline', '', limit);
        else if (data === null)
            result = {state: 'loading', last_success: this._checkSuccess.get(key) ?? null,
                updated_at: now()};
        else
            result = data;
        return {
            ...result,
            label: record.label,
            query: record.query,
            unit: record.unit,
            warn: record.warn,
            critical: record.critical,
            history: this._series.get(key),
        };
    }

    _prometheusAlerts(widget, base) {
        const key = alertsCacheKey(widget.id, base);
        const request = prometheusAlertsRequest(base);
        const data = this._get(key, widget, async () => {
            const [status, body] = await this._fetch(request.url, {
                method: request.method,
                headers: request.headers,
                body: request.body,
                allowedHosts: [prometheusHost(base)],
            });
            if (status === BLOCKED)
                return failure('blocked');
            if (status === null)
                return failure('unreachable');
            const parsed = parsePrometheusAlerts(body);
            if (!ok(status)) {
                if (parsed?.error)
                    return failure(parsed.error);
                return statusError(status);
            }
            if (parsed === null)
                return failure('bad-reply');
            if (parsed.error)
                return failure(parsed.error);
            return {...parsed, updated_at: now()};
        }, PROMETHEUS_ALERTS_INTERVAL);
        if (data === null)
            return offline() ? failure('offline') : {alerts: [], firing: 0, pending: 0, loading: true};
        return data;
    }

    _grafana(widget, options, showAlerts) {
        const configured = String(options.grafana_url ?? '');
        const base = grafanaBase(configured);
        if (!base) {
            // An entered but refused address (credentials, query, fragment)
            // is reported, never silently dropped. Nothing is fetched.
            return configured.trim() ? {invalid: true} : null;
        }
        const token = this._secret(widget.id, GRAFANA_SECRET_NAME, configured) ?? '';
        const healthRequest = grafanaHealthRequest(base, token);
        const healthKey = grafanaCacheKey('health', widget.id, base, token);
        const health = this._get(healthKey, widget, async () => {
            const [status, body] = await this._fetch(healthRequest.url, {
                method: healthRequest.method,
                headers: healthRequest.headers,
                body: healthRequest.body,
                allowedHosts: [grafanaHost(base)],
            });
            if (status === BLOCKED)
                return failure('blocked');
            if (status === null)
                return failure('unreachable');
            // Grafana answers 503 with {"database": "failing"} when its
            // database is down; that is a health result, not a bad reply.
            const parsed = parseGrafanaHealth(body);
            if (!ok(status) && !(status === 503 && parsed?.database))
                return statusError(status);
            if (parsed === null)
                return failure('bad-reply');
            if (parsed.error)
                return failure(parsed.error);
            return {...parsed, updated_at: now()};
        }, 300);
        // Grafana's alert API needs an authenticated viewer. Without a token
        // only the public health endpoint is read, so an anonymous setup
        // does not show a permanent "auth failed" row.
        let alerts = null;
        if (showAlerts && token) {
            const request = grafanaAlertsRequest(base, token);
            const key = grafanaCacheKey('alerts', widget.id, base, token);
            alerts = this._get(key, widget, async () => {
                const [status, body] = await this._fetch(request.url, {
                    method: request.method,
                    headers: request.headers,
                    body: request.body,
                    allowedHosts: [grafanaHost(base)],
                });
                if (status === BLOCKED)
                    return failure('blocked');
                if (status === null)
                    return failure('unreachable');
                const parsed = parseGrafanaAlerts(body);
                if (!ok(status)) {
                    if (parsed?.error)
                        return failure(parsed.error);
                    return statusError(status);
                }
                if (parsed === null)
                    return failure('bad-reply');
                if (parsed.error)
                    return failure(parsed.error);
                return {...parsed, updated_at: now()};
            }, PROMETHEUS_ALERTS_INTERVAL);
            if (alerts === null) {
                alerts = offline()
                    ? failure('offline') : {alerts: [], firing: 0, pending: 0, loading: true};
            }
        }
        return {
            base,
            dashboards: dashboardsUrl(base),
            health: health ?? (offline() ? failure('offline') : {loading: true}),
            alerts,
        };
    }

    _prometheus(widget, options) {
        const base = prometheusBase(options.url);
        if (!base)
            return null;
        const checks = parseRecords(options.checks, parseCheckRecord)
            .slice(0, MAX_PROMETHEUS_CHECKS);
        const showAlerts = options.show_alerts !== false;
        const results = checks.map(record => this._prometheusCheck(widget, base, record));
        const alerts = showAlerts ? this._prometheusAlerts(widget, base) : null;
        const grafana = this._grafana(widget, options, showAlerts);
        const stale = results.some(result => result?.stale) ||
            Boolean(alerts?.stale) || Boolean(grafana?.health?.stale) ||
            Boolean(grafana?.alerts?.stale);
        return {checks: results, alerts, grafana, updated_at: now(), stale};
    }

    // -- Plex server load -----------------------------------------------------
    //
    // The Plex half reuses _plex (same secret binding, cache key, host
    // pinning, poll clamp, and stale handling) without posters. Each new
    // successful poll adds one point to the in-memory load series; repeated
    // rebuilds of the same reply add nothing. The optional Prometheus half
    // reuses _prometheusCheck, so each host check has its own key, history,
    // and stale cap. Neither half can blank the other.
    _plexLoadHistory(widget, provider, base, plex) {
        const key = `plex_load:${widget.id}:${fingerprint(`${provider}|${base}`)}`;
        if (plex && Array.isArray(plex.sessions) && !plex.stale &&
                typeof plex.updated_at === 'number') {
            const last = this._series.points(`${key}:streams`).at(-1);
            if (last?.t !== plex.updated_at) {
                const summary = loadSummary(plex);
                this._series.push(`${key}:streams`, summary.streams, plex.updated_at);
                this._series.push(`${key}:transcodes`, summary.transcode, plex.updated_at);
                if (summary.bandwidth !== null)
                    this._series.push(`${key}:bandwidth`, summary.bandwidth, plex.updated_at);
            }
        }
        return {
            streams: this._series.get(`${key}:streams`),
            transcodes: this._series.get(`${key}:transcodes`),
            bandwidth: this._series.get(`${key}:bandwidth`),
        };
    }

    _plex_load(widget, options) {
        const provider = loadProvider(options.media_provider);
        const base = serverBase(options.url);
        let plex = null;
        let history = {streams: [], transcodes: [], bandwidth: []};
        if (base) {
            plex = this._plex(widget, {...options, media_provider: provider, show_art: false});
            history = this._plexLoadHistory(widget, provider, base, plex);
        }
        // Without a Plex address the model shows only "Add your server", so
        // host checks would be fetched and discarded; skip them.
        if (!base)
            return {plex, history, checks: [], prometheus: null, updated_at: now(), stale: false};
        const {checks, prometheus} = this._hostChecks(widget, options);
        const stale = Boolean(plex?.stale) || checks.some(check => check?.stale);
        return {plex, history, checks, prometheus, updated_at: now(), stale};
    }

    // Optional host checks (Plex server load, AI inference): one
    // _prometheusCheck per record, so each has its own key, history, and
    // stale cap. Nothing is fetched without a usable Prometheus address.
    _hostChecks(widget, options) {
        const configured = String(options.prometheus_url ?? '');
        const prometheusRoot = prometheusBase(configured);
        let prometheus = null;
        let checks = [];
        if (prometheusRoot) {
            prometheus = {base: prometheusRoot};
            checks = parseRecords(options.checks, parseCheckRecord)
                .slice(0, MAX_LOAD_CHECKS)
                .map(record => this._prometheusCheck(widget, prometheusRoot, record));
        } else if (configured.trim()) {
            // Refused (credentials, query, fragment): reported, never fetched.
            prometheus = {invalid: true};
        }
        return {checks, prometheus};
    }

    // -- AI inference ---------------------------------------------------------
    //
    // Only GET requests to status endpoints: the backend's /health,
    // /v1/models, and /metrics, and LiteLLM's public readiness/liveness
    // probes. No completion is ever sent. The optional API key goes only to
    // /v1/models and /metrics on the configured backend host, in an
    // Authorization header; cache keys hold only its fingerprint. Health,
    // metrics, LiteLLM, and each host check have separate cache keys, so one
    // failing source never blanks another.
    _inferenceHealth(widget, base, key, secret) {
        const request = inferenceHealthRequest(base);
        const allowedHosts = [sources.hostOf(base)];
        const probeKey = fingerprint(base);
        return this._get(key, widget, async () => {
            const previous = this._inferenceState.get(key) ?? null;
            const continuous = previous?.down_since === null &&
                typeof previous?.last_ready === 'number';
            // LiteLLM guard: before the first /health on this address, and
            // again after any failure, ask the LiteLLM-only liveness path.
            // A LiteLLM answer means /health is never called here (it would
            // send a request to every model); the verdict is rechecked at
            // most every 10 minutes.
            const cached = this._inferenceProbe.get(probeKey);
            const fresh = cached && now() - cached.at < 600;
            if (cached?.verdict === 'litellm' && fresh)
                return {error: 'is-litellm', reason: 'probe', updated_at: now()};
            // A "backend" verdict is trusted only while fresh, even when the
            // backend stays ready, so a proxy swapped in on the same address
            // is caught by the safe probe before its /health is called.
            if (!(continuous && cached?.verdict === 'backend' && fresh)) {
                const probe = litellmProbeRequest(base);
                const [probeStatus, probeBody] = await this._fetch(probe.url, {
                    method: probe.method, headers: probe.headers, body: probe.body, allowedHosts,
                });
                const verdict = probeStatus === BLOCKED ? null : probeVerdict(probeStatus, probeBody);
                if (verdict)
                    this._remember(this._inferenceProbe, probeKey, {verdict, at: now()});
                if (verdict === 'litellm') {
                    this._inferenceState.delete(key);
                    return {error: 'is-litellm', reason: 'probe', updated_at: now()};
                }
                if (verdict === null) {
                    // No answer at all (or a refused redirect): /health would
                    // fare no better, so it is not sent this round.
                    const at = now();
                    const parsed = {error: probeStatus === BLOCKED ? 'blocked' : 'unreachable'};
                    const availability = trackAvailability(previous, parsed, at);
                    const result = {
                        state: null, error: parsed.error, message: '',
                        detected: previous?.detected ?? null, models: null, models_error: null,
                        last_ready: availability.last_ready, down_since: availability.down_since,
                        drops: availability.drops, updated_at: at,
                    };
                    this._remember(this._inferenceState, key, {...result, models_at: null});
                    return result;
                }
            }
            const [status, body] = await this._fetch(request.url, {
                method: request.method, headers: request.headers, body: request.body, allowedHosts,
            });
            const at = now();
            const parsed = status === BLOCKED ? {error: 'blocked'} : parseInferenceHealth(status, body);
            const availability = trackAvailability(previous, parsed, at);
            // Model identity is re-read after every outage and at most every
            // MODELS_MAX_AGE seconds while the backend stays up.
            let models = continuous ? previous.models ?? null : null;
            let modelsError = continuous ? previous.models_error ?? null : null;
            let modelsAt = continuous ? previous.models_at ?? null : null;
            let detected = continuous ? previous.detected ?? null : null;
            if (parsed.state === 'ready') {
                if (!continuous || modelsAt === null || at - modelsAt >= MODELS_MAX_AGE) {
                    const modelsReq = inferenceModelsRequest(base, secret);
                    const [modelStatus, modelBody] = await this._fetch(modelsReq.url, {
                        method: modelsReq.method, headers: modelsReq.headers,
                        body: modelsReq.body, allowedHosts,
                    });
                    const list = ok(modelStatus) ? parseInferenceModels(modelBody) : null;
                    modelsAt = at;
                    if (list) {
                        models = list.models;
                        modelsError = null;
                        detected = list.hint ?? detected;
                    } else {
                        models = null;
                        modelsError = modelStatus === BLOCKED ? 'blocked'
                            : ok(modelStatus) ? 'bad-reply' : statusError(modelStatus).error;
                    }
                }
                detected = detected ?? parsed.hint ?? null;
            } else {
                models = null;
                modelsError = null;
                modelsAt = null;
                // Keep the last detected backend through an outage so the
                // startup hint fits it; it is re-detected once ready.
                detected = parsed.hint ?? previous?.detected ?? null;
            }
            const result = {
                state: parsed.state ?? null,
                error: parsed.error ?? null,
                message: parsed.message ?? '',
                detected,
                models,
                models_error: modelsError,
                last_ready: availability.last_ready,
                down_since: availability.down_since,
                drops: availability.drops,
                updated_at: at,
            };
            this._remember(this._inferenceState, key, {...result, models_at: modelsAt});
            return result;
        }, INFERENCE_HEALTH_INTERVAL);
    }

    // Transient metrics failures keep the last good scrape for the shared
    // stale window; auth/not-enabled failures replace it at once.
    _staleMetrics(key, code) {
        const previous = this._inferenceGood.get(key);
        const transient = ['unreachable', 'offline', 'rate-limited', 'timeout'];
        if (!previous || !transient.includes(code) ||
                now() - (previous.updated_at ?? 0) > staleLimit(MIN_INTERVAL)) {
            this._inferenceGood.delete(key);
            return failure(code);
        }
        return {...previous, stale: true, last_error: code};
    }

    _inferenceMetrics(widget, base, key, secret) {
        const request = inferenceMetricsRequest(base, secret);
        const data = this._get(key, widget, async () => {
            const [status, body] = await this._fetch(request.url, {
                method: request.method, headers: request.headers, body: request.body,
                allowedHosts: [sources.hostOf(base)],
            });
            if (status === BLOCKED)
                return this._staleMetrics(key, 'blocked');
            if (status === null)
                return this._staleMetrics(key, 'unreachable');
            // llama-server without --metrics answers 501.
            if (status === 404 || status === 501)
                return this._staleMetrics(key, 'not-enabled');
            if (!ok(status))
                return this._staleMetrics(key, statusError(status).error);
            const parsed = parseInferenceMetrics(body);
            if (parsed === null)
                return this._staleMetrics(key, 'unrecognized');
            const at = now();
            const sample = {...parsed, at};
            const rates = metricRates(this._inferenceSample.get(key) ?? null, sample);
            this._remember(this._inferenceSample, key, sample);
            if (typeof parsed.running === 'number')
                this._series.push(`${key}:active`, parsed.running, at);
            if (typeof rates.generation_tps === 'number')
                this._series.push(`${key}:tokens`, rates.generation_tps, at);
            const result = {...parsed, rates, updated_at: at, stale: false};
            this._remember(this._inferenceGood, key, result);
            return result;
        }, METRICS_MIN_INTERVAL);
        const history = {
            active: this._series.get(`${key}:active`),
            tokens: this._series.get(`${key}:tokens`),
        };
        if (data === null)
            return offline() ? {...this._staleMetrics(key, 'offline'), history} : {loading: true, history};
        // A cached scrape from before an outage is not shown as current
        // while the first scrape after recovery is in flight.
        const outage = this._inferenceOutage.get(key);
        if (typeof outage === 'number') {
            if (!(typeof data.updated_at === 'number' && data.updated_at >= outage))
                return {loading: true, history};
            this._inferenceOutage.delete(key);
        }
        return {...data, history};
    }

    _inferenceLitellm(widget, options) {
        const configured = String(options.litellm_url ?? '');
        const base = inferenceBase(configured);
        if (!base)
            return configured.trim() ? {invalid: true} : null;
        const key = `inference:litellm:${widget.id}:${fingerprint(base)}`;
        const allowedHosts = [sources.hostOf(base)];
        const data = this._get(key, widget, async () => {
            let request = litellmRequest(base);
            let [status, body] = await this._fetch(request.url, {
                method: request.method, headers: request.headers, body: request.body, allowedHosts,
            });
            if (status === BLOCKED)
                return failure('blocked');
            let parsed = parseLitellm(status, body);
            // Older proxies have no readiness probe; fall back to liveness.
            if (parsed.error === 'not-found') {
                request = litellmRequest(base, '/health/liveliness');
                [status, body] = await this._fetch(request.url, {
                    method: request.method, headers: request.headers, body: request.body,
                    allowedHosts,
                });
                if (status === BLOCKED)
                    return failure('blocked');
                parsed = parseLitellm(status, body, '/health/liveliness');
            }
            return {...parsed, updated_at: now()};
        }, LITELLM_MIN_INTERVAL);
        if (data === null)
            return offline() ? failure('offline') : {loading: true};
        return data;
    }

    _inference(widget, options) {
        const base = inferenceBase(options.url);
        if (!base)
            return null;
        const configured = backendChoice(options.backend);
        const secret = this._secret(widget.id, 'token', options.url) ?? '';
        const key = `inference:${widget.id}:${fingerprint(`${configured}|${base}`)}:${fingerprint(secret)}`;
        let health;
        if (backendIsLitellm(options)) {
            // The backend field holds the LiteLLM address: never probe it.
            health = {error: 'is-litellm', reason: 'configured', updated_at: now()};
        } else {
            health = this._inferenceHealth(widget, base, key, secret);
            if (health === null)
                health = offline() ? failure('offline') : {loading: true};
        }
        // Metrics are read only while the backend answers /health; a cold or
        // restarting backend has none, and its old counters must not turn
        // into a rate spanning the outage.
        let metrics = null;
        if (health.state === 'ready') {
            metrics = this._inferenceMetrics(widget, base, `${key}:metrics`, secret);
        } else if (!health.loading) {
            const metricsKey = `${key}:metrics`;
            this._inferenceSample.delete(metricsKey);
            this._inferenceGood.delete(metricsKey);
            // Sparklines restart after an outage instead of spanning it, and
            // the cached pre-outage scrape is retired (see _inferenceMetrics).
            this._series.delete(`${metricsKey}:active`);
            this._series.delete(`${metricsKey}:tokens`);
            if (!this._inferenceOutage.has(metricsKey)) {
                this._remember(this._inferenceOutage, metricsKey, now());
                this._throttle.expire(metricsKey);
            }
        }
        const litellm = this._inferenceLitellm(widget, options);
        const {checks, prometheus} = this._hostChecks(widget, options);
        const stale = Boolean(metrics?.stale) || checks.some(check => check?.stale);
        return {health, metrics, litellm, checks, prometheus, updated_at: now(), stale};
    }

    // -- Local files and settings ------------------------------------------------
    _localGet(key, widget, producer, minimum = 30) {
        if (GLib.getenv('WIDGETRY_NO_HOST_ACCESS'))
            return null;
        this._keys.set(widget.id, key);
        return this._throttle.get(key, Math.max(minimum, widget.refresh) * this._factor, producer,
            () => this._onUpdate?.(widget.type)) ?? null;
    }

    // Community widgets: the manifest is read (and its review checked) at
    // every fetch, so removing or changing a plugin takes effect at once.
    _plugin(widget, options) {
        if (!options.plugin)
            return null;
        const id = options.plugin;
        const key = `plugin:${widget.id}:${id}:${JSON.stringify(options.settings)}`;
        return this._get(key, widget, async () => {
            const {manifest, error} = await loadPlugin(id, this._cancellable);
            if (!manifest)
                return failure(error);
            this._pluginRefresh.set(id, manifest.refresh);
            const settings = effectiveSettings(manifest, options.settings);
            const source = manifest.source;
            let json;
            if (source.type === 'command') {
                const argv = source.argv;
                if (!isApproved(pluginApprovalId(id), argv))
                    return failure('command-not-approved');
                const [status, stdout] = await this._runCommand(argv, 15);
                if (status !== 0)
                    return failure('bad-reply');
                if (source.format === 'text')
                    return {manifest, json: textData(stdout), updated_at: now()};
                json = stdout;
            } else if (source.type === 'file') {
                const bytes = await readLocal(source.path, {cancellable: this._cancellable});
                if (bytes === null)
                    return failure('no-file');
                const text = decodeText(bytes);
                if (source.format === 'text')
                    return {manifest, json: textData(text), updated_at: now()};
                json = text;
            } else {
                let url;
                try {
                    url = sourceUrl(manifest, settings);
                } catch (_error) {
                    return failure('bad-reply');
                }
                const [status, body] = await this._fetch(url, {
                    headers: {Accept: 'application/json'},
                    allowedHosts: manifest.permissions.hosts,
                });
                if (status === BLOCKED)
                    return failure('blocked');
                if (!ok(status))
                    return statusError(status);
                const text = decodeText(body);
                if (source.format === 'text')
                    return {manifest, json: textData(text), updated_at: now()};
                json = text;
            }
            try {
                return {manifest, json: JSON.parse(json), updated_at: now()};
            } catch (_error) {
                return failure('bad-reply');
            }
        }, Math.max(MIN_INTERVAL, this._pluginRefresh.get(id) ?? 60));
    }

    _tasks(widget, options) {
        const path = options.file;
        if (!path)
            return null;
        return this._localGet(`tasks:${path}`, widget, async () => {
            const bytes = await readLocal(path, {cancellable: this._cancellable});
            return bytes === null ? failure('no-file') : {tasks: sources.parseTodo(bytes), updated_at: now()};
        }, 10);
    }

    _backup(widget, options) {
        const path = options.file;
        return this._localGet(`backup:${path}`, widget, async () => {
            if (path) {
                const stamp = await modifiedTime(path, this._cancellable);
                if (stamp === null)
                    return failure('no-file');
                return {
                    source: 'file', name: GLib.path_get_basename(path), last: stamp,
                    last_run: null, period_days: null, updated_at: now(),
                };
            }
            return {...dejaDupSettings() ?? {source: null}, updated_at: now()};
        }, 60);
    }
}
