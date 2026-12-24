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

import {Throttle} from './providers.js';
import * as sources from './sources.js';
import {USER_AGENT} from './weather.js';

const MAX_REPLY = 2 * 1024 * 1024;
const CHUNK = 65536;
const MIN_INTERVAL = 60;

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
// `fetch(url, options)` is injectable for tests (soupFetch by default).
export class Online {
    constructor(onUpdate, {fetch = null} = {}) {
        this._onUpdate = onUpdate;
        this._throttle = new Throttle();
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

    _get(key, widget, producer, minimum = MIN_INTERVAL) {
        if (offline())
            return null;
        return this._throttle.get(key, Math.max(minimum, widget.refresh), producer,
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
}
