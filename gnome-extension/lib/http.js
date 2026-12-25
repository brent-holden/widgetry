// HTTP fetching for the online widgets (moved out of lib/online.js).
//
// GNOME Shell must never block: every request is an asynchronous libsoup
// call with a timeout, replies are read in chunks up to 2 MiB, and
// everything is cancelled when the extension is disabled.
//
// `soupFetch` normally lets libsoup follow redirects. When `allowedHosts` is
// supplied (plugin fetches), redirects are instead followed manually, at
// most five hops, and only while every hop stays on a declared host. A
// refused hop resolves to the distinct `BLOCKED` sentinel so callers can tell
// a policy refusal from an unreachable host.

import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import * as sources from './sources.js';

const MAX_REPLY = 2 * 1024 * 1024;
const CHUNK = 65536;
const MAX_HOPS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

// A policy refusal, distinct from a null (unreachable) status.
export const BLOCKED = Symbol('blocked');

export function offline() {
    return Boolean(GLib.getenv('WIDGETRY_WEATHER_OFFLINE') || GLib.getenv('WIDGETRY_NO_HOST_ACCESS'));
}

function schemeOf(url) {
    try {
        return GLib.Uri.parse(url, GLib.UriFlags.NONE).get_scheme();
    } catch (_error) {
        return null;
    }
}

// host[:port] in the same normalized form GLib uses for a URI: lower-case
// IDNA/punycode host, numeric port, brackets around IPv6. An absent port stays
// distinct from an explicit one (a declared `example.com` does not implicitly
// allow `example.com:443`).
function hostPort(host, port) {
    let name = host.toLowerCase();
    if (name.includes(':'))
        name = `[${name}]`;
    return port === -1 ? name : `${name}:${port}`;
}

// Allow-list entries are host[:port] strings (validated by plugins.js), but
// normalize them through GLib too so `example.com:0443` and a Unicode IDN
// compare the same way as the redirect candidate. Anything with userinfo,
// a path, query or fragment is not a host entry and never matches.
function allowedHost(entry) {
    const text = String(entry);
    try {
        const uri = GLib.Uri.parse(`http://${text}`, GLib.UriFlags.NONE);
        if (uri.get_user() !== null || uri.get_password() !== null)
            return null;
        if ((uri.get_path() && uri.get_path() !== '/') || uri.get_query() !== null ||
                uri.get_fragment() !== null)
            return null;
        const host = uri.get_host();
        return host ? hostPort(host, uri.get_port()) : null;
    } catch (_error) {
        return null;
    }
}

// Where a redirect from `current` may go, or BLOCKED. `location` is the
// response's Location header; relative values resolve against `current`.
// The host is taken from GLib's parsed URI (the same parser libsoup uses),
// so a multi-"@" authority cannot make the check and the request disagree.
// Userinfo is refused outright, https -> http is refused, and an explicitly
// empty Location means "no redirect". Returns null when there is no Location.
export function redirectTarget(current, location, allowedHosts = []) {
    if (typeof location !== 'string' || !location.trim())
        return null;
    let target;
    let uri;
    try {
        target = GLib.Uri.resolve_relative(current, location, GLib.UriFlags.NONE);
        uri = GLib.Uri.parse(target, GLib.UriFlags.NONE);
    } catch (_error) {
        return BLOCKED;
    }
    const scheme = uri.get_scheme();
    if (scheme !== 'http' && scheme !== 'https')
        return BLOCKED;
    if (schemeOf(current) === 'https' && scheme === 'http')
        return BLOCKED;
    if (uri.get_user() !== null || uri.get_password() !== null)
        return BLOCKED;
    const host = uri.get_host();
    if (!host)
        return BLOCKED;
    const candidate = hostPort(host, uri.get_port());
    const allowed = (Array.isArray(allowedHosts) ? allowedHosts : []).map(allowedHost);
    return allowed.includes(candidate) ? target : BLOCKED;
}

// One request. Resolves [status, bytes, Location]; status is null when the
// host is unreachable. Rejects only when `cancellable` is cancelled.
function sendOnce(session, url, {method, headers, body, cancellable, manual}) {
    return new Promise((resolve, reject) => {
        let message;
        try {
            message = Soup.Message.new(method, url);
        } catch (_error) {
            message = null;
        }
        if (!message) {
            resolve([null, new Uint8Array(), null]);
            return;
        }
        if (manual)
            message.flags |= Soup.MessageFlags.NO_REDIRECT;
        const requestHeaders = message.get_request_headers();
        for (const [name, value] of Object.entries(headers))
            requestHeaders.replace(name, value);
        if (body !== null)
            message.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(body)));
        session.send_async(message, GLib.PRIORITY_LOW, cancellable, (source, result) => {
            let stream;
            try {
                stream = source.send_finish(result);
            } catch (error) {
                if (cancellable?.is_cancelled())
                    reject(error);
                else
                    resolve([null, new Uint8Array(), null]);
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
                resolve([message.get_status(), all, message.get_response_headers().get_one('Location')]);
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

// Resolves [status, Uint8Array]; status is null when the host is unreachable
// and BLOCKED when a pinned redirect was refused. Rejects only when
// `cancellable` is cancelled.
export async function soupFetch(session, url, {
    method = 'GET', headers = {}, body = null, cancellable = null, allowedHosts = null,
} = {}) {
    if (offline() || !sources.isHttpUrl(url))
        return [null, new Uint8Array()];
    const manual = allowedHosts !== null && allowedHosts !== undefined;
    let current = url;
    let currentMethod = method;
    let currentBody = body;
    for (let hop = 0; ; hop++) {
        // eslint-disable-next-line no-await-in-loop
        const [status, bytes, location] = await sendOnce(session, current, {
            method: currentMethod, headers, body: currentBody, cancellable, manual,
        });
        if (!manual || !REDIRECTS.has(status))
            return [status, bytes];
        const target = redirectTarget(current, location, allowedHosts);
        if (target === null)
            return [status, bytes];
        if (target === BLOCKED || hop >= MAX_HOPS)
            return [BLOCKED, new Uint8Array()];
        if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
            currentMethod = 'GET';
            currentBody = null;
        }
        current = target;
    }
}