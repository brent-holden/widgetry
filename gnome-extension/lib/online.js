// Fetching for the online widgets on the desktop (mirrors widgetry/online.py).
//
// GNOME Shell must never block: every request is an asynchronous libsoup
// call with a timeout, replies are read in chunks up to 2 MiB, and
// everything is cancelled when the extension is disabled. Results are cached
// per widget settings by Throttle, so two cards with the same feed share one
// request. onUpdate(type) runs when fresh data arrives.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {getSecret} from './credentials.js';
import {decodeText} from './io.js';
import {effectiveSettings, loadPlugin, sourceUrl, textData} from './plugins.js';
import {Throttle} from './providers.js';
import * as radar from './radar.js';
import {formatFixed} from './stats.js';
import * as sources from './sources.js';
import {USER_AGENT} from './weather.js';

const MAX_REPLY = 2 * 1024 * 1024;
const CHUNK = 65536;
const MIN_INTERVAL = 60;
const MAX_FILE = 1024 * 1024;
const SYNCTHING_CONFIGS = ['.local/state/syncthing/config.xml', '.config/syncthing/config.xml'];
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const TIMEOUT = 15;

const now = () => GLib.get_real_time() / 1e6;
const failure = code => ({error: code, updated_at: now()});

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

export function offline() {
    return Boolean(GLib.getenv('WIDGETRY_WEATHER_OFFLINE') || GLib.getenv('WIDGETRY_NO_HOST_ACCESS'));
}

const ok = status => status !== null && status >= 200 && status < 300;

// Resolves [status, Uint8Array]; status is null when the host is unreachable.
// Rejects only when `cancellable` is cancelled.
export function soupFetch(session, url, {method = 'GET', headers = {}, body = null, cancellable = null} = {}) {
    if (offline() || !sources.isHttpUrl(url))
        return Promise.resolve([null, new Uint8Array()]);
    let message;
    try {
        message = Soup.Message.new(method, url);
    } catch (_error) {
        message = null;
    }
    if (!message)
        return Promise.resolve([null, new Uint8Array()]);
    const requestHeaders = message.get_request_headers();
    for (const [name, value] of Object.entries(headers))
        requestHeaders.replace(name, value);
    if (body !== null)
        message.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(body)));
    return new Promise((resolve, reject) => {
        session.send_async(message, GLib.PRIORITY_LOW, cancellable, (source, result) => {
            let stream;
            try {
                stream = source.send_finish(result);
            } catch (error) {
                if (cancellable?.is_cancelled())
                    reject(error);
                else
                    resolve([null, new Uint8Array()]);
                return;
            }
            const chunks = [];
            let size = 0;
            const finish = () => {
                stream.close_async(GLib.PRIORITY_LOW, null, (closing, closed) => {
                    try {
                        closing.close_finish(closed);
                    } catch (_error) {
                        // Nothing more to read either way.
                    }
                });
                const all = new Uint8Array(size);
                let offset = 0;
                for (const chunk of chunks) {
                    all.set(chunk, offset);
                    offset += chunk.length;
                }
                resolve([message.get_status(), all]);
            };
            const readNext = () => {
                stream.read_bytes_async(CHUNK, GLib.PRIORITY_LOW, cancellable, (input, read) => {
                    let data;
                    try {
                        data = input.read_bytes_finish(read).toArray();
                    } catch (error) {
                        if (cancellable?.is_cancelled())
                            reject(error);
                        else
                            finish();
                        return;
                    }
                    if (!data.length) {
                        finish();
                        return;
                    }
                    const room = MAX_REPLY - size;
                    chunks.push(data.length > room ? data.subarray(0, room) : data);
                    size += Math.min(room, data.length);
                    if (size >= MAX_REPLY)
                        finish();
                    else
                        readNext();
                });
            };
            readNext();
        });
    });
}

// Data for every type in livecards.js LIVE_TYPES except next_meeting.
// `fetch(url, options)`, `imap(...)` and `secret(id, name, bound)` are
// injectable for tests (soupFetch, imapStatus and getSecret by default).
export class Online {
    constructor(onUpdate, {fetch = null, imap = null, secret = getSecret} = {}) {
        this._onUpdate = onUpdate;
        this._secret = secret;
        this._piholeSids = new Map();
        this._imap = imap ?? ((...args) => imapStatus(...args, this._cancellable));
        this._throttle = new Throttle();
        this._keys = new Map(); // widget id -> its last cache key, for refresh()
        this._pluginRefresh = new Map(); // plugin id -> the manifest's shortest refresh
        this._radarImages = new Map(); // radar cache key -> {time, path} of the newest image
        this._factor = 1;
        this._cancellable = new Gio.Cancellable();
        this._session = null;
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
        this._onUpdate = null;
    }

    // Multiplies fetch intervals (lib/power.js: on battery).
    setPace(factor) {
        this._factor = Math.max(1, factor);
    }

    // Fetches a widget's data again at its next update.
    refresh(widget) {
        const key = this._keys.get(widget.id);
        if (key !== undefined)
            this._throttle.expire(key);
    }

    _get(key, widget, producer, minimum = MIN_INTERVAL) {
        if (offline())
            return null;
        this._keys.set(widget.id, key);
        return this._throttle.get(key, Math.max(minimum, widget.refresh) * this._factor, producer,
            () => this._onUpdate?.(widget.type)) ?? null;
    }

    async _body(url, headers = {}) {
        const [status, body] = await this._fetch(url, {headers});
        return ok(status) ? body : null;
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
        const url = sources.airQualityUrl(options.latitude, options.longitude);
        return this._get(`air_quality:${url}`, widget,
            async () => sources.parseAirQuality(await this._body(url)), 600);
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
        const url = sources.cloudsUrl(options.latitude, options.longitude);
        return this._get(`clouds:${url}`, widget, async () => sources.parseClouds(await this._body(url)), 900);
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
            let json;
            if (manifest.source.type === 'file') {
                const bytes = await readLocal(manifest.source.path, {cancellable: this._cancellable});
                if (bytes === null)
                    return failure('no-file');
                const text = decodeText(bytes);
                if (manifest.source.format === 'text')
                    return {manifest, json: textData(text), updated_at: now()};
                json = text;
            } else {
                let url;
                try {
                    url = sourceUrl(manifest, settings);
                } catch (_error) {
                    return failure('bad-reply');
                }
                const [status, body] = await this._fetch(url, {headers: {Accept: 'application/json'}});
                if (!ok(status))
                    return statusError(status);
                json = body;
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
