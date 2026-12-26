// Community plugin management for the GJS CLI (a port of the management half
// of widgetry/plugins.py).
//
// The pure manifest/index/review rules live in the extension's lib/plugins.js
// and are reused here; this file owns the user's plugin folders, the review
// grants (plugins.json) and the network fetches. GTK/Adw are not imported.

import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Soup from 'gi://Soup?version=3.0';

import {errnoError} from './errno.js';
import {readStdinLine, stdinIsTty, writeStdout} from './stdio.js';

export const INDEX_URL = 'https://raw.githubusercontent.com/brent-holden/widgetry/main/plugins/index.json';
export const MAX_MANIFEST = 64 * 1024;
const ID_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

export class PluginError extends Error {
    constructor(message) {
        super(message);
        this.name = 'PluginError';
    }
}

function repr(value) {
    const text = String(value);
    const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
    let out = quote;
    for (const char of text) {
        const code = char.codePointAt(0);
        if (char === '\\' || char === quote)
            out += `\\${char}`;
        else if (char === '\n')
            out += '\\n';
        else if (char === '\r')
            out += '\\r';
        else if (char === '\t')
            out += '\\t';
        else if (code < 0x20 || code === 0x7f)
            out += `\\x${code.toString(16).padStart(2, '0')}`;
        else
            out += char;
    }
    return `${out}${quote}`;
}

export function pluginsDir() {
    const base = GLib.getenv('XDG_DATA_HOME') ||
        GLib.build_filenamev([GLib.get_home_dir(), '.local', 'share']);
    return GLib.build_filenamev([base, 'widgetry', 'plugins']);
}

export function grantsPath() {
    const base = GLib.getenv('XDG_STATE_HOME') || GLib.get_user_state_dir();
    return GLib.build_filenamev([base, 'widgetry', 'plugins.json']);
}

export function manifestPath(pluginId) {
    if (!ID_RE.test(pluginId))
        throw new PluginError(`not a plugin id: ${repr(pluginId)}`);
    return GLib.build_filenamev([pluginsDir(), pluginId, 'manifest.json']);
}

export function digest(bytes) {
    return GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, bytes);
}

function readBytes(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? bytes : null;
    } catch (_error) {
        return null;
    }
}

function readText(path) {
    const bytes = readBytes(path);
    return bytes === null ? null : new TextDecoder().decode(bytes);
}

function hasUtf8Bom(bytes) {
    return bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
}

// Reads at most `limit` bytes, so a huge local manifest cannot be loaded
// whole just to be rejected by parseManifest (Python reads MAX_MANIFEST + 1).
function readBytesOrThrow(path, limit = null) {
    if (limit === null) {
        try {
            const [, bytes] = GLib.file_get_contents(path);
            return bytes;
        } catch (error) {
            throw errnoError(path, error);
        }
    }
    let stream;
    try {
        stream = Gio.File.new_for_path(path).read(null);
    } catch (error) {
        throw errnoError(path, error);
    }
    const chunks = [];
    let total = 0;
    try {
        while (total < limit) {
            const chunk = stream.read_bytes(Math.min(65536, limit - total), null).toArray();
            if (!chunk.length)
                break;
            chunks.push(chunk);
            total += chunk.length;
        }
    } catch (error) {
        throw errnoError(path, error);
    } finally {
        try {
            stream.close(null);
        } catch (_error) {
            // Closing a read stream cannot lose data.
        }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes;
}

function sortedJson(value) {
    if (Array.isArray(value))
        return value.map(sortedJson);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedJson(value[key])]));
    }
    return value;
}

// Python json.dumps(..., indent=2, sort_keys=True) with ensure_ascii=True.
function grantsJson(grants) {
    const text = JSON.stringify(sortedJson({version: 1, plugins: grants}), null, 2);
    return text.replace(/[\u007f-\uffff]/g, char =>
        `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function readGrants() {
    try {
        const raw = JSON.parse(readText(grantsPath()) ?? '');
        const plugins = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw.plugins : null;
        return plugins && typeof plugins === 'object' && !Array.isArray(plugins) ? plugins : {};
    } catch (_error) {
        return {};
    }
}

export async function writeGrants(io, grants) {
    const path = grantsPath();
    await io.makeDirectories(GLib.path_get_dirname(path));
    return io.writePrivateAsync(path, grantsJson(grants));
}

export function updateSource(source) {
    return source.startsWith('index:') ? source.slice('index:'.length) : source;
}

function removeTree(path) {
    const file = Gio.File.new_for_path(path);
    let type;
    try {
        type = file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    } catch (_error) {
        return;
    }
    if (type === Gio.FileType.DIRECTORY) {
        let child;
        const children = file.enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        while ((child = children.next_file(null)) !== null)
            removeTree(GLib.build_filenamev([path, child.get_name()]));
        children.close(null);
    }
    try {
        file.delete(null);
    } catch (_error) {
        // Already gone.
    }
}

// The extension's pure plugin rules plus the CLI's own state/network.
export class PluginManager {
    constructor({plugins, http, approvals, layouts, io, indexUrl = INDEX_URL, session = null}) {
        this.lib = plugins;
        this.http = http;
        this.approvals = approvals;
        this.layouts = layouts;
        this.io = io;
        this.indexUrl = indexUrl;
        this._session = session;
        this._ownsSession = session === null;
    }

    session() {
        this._session ??= new Soup.Session({timeout: 15});
        return this._session;
    }

    destroy() {
        if (this._ownsSession) {
            this._session?.abort();
            this._session = null;
        }
    }

    parseManifest(payload) {
        if (payload.length > MAX_MANIFEST)
            throw new PluginError('the manifest is too large');
        // Python's json.loads rejects a leading U+FEFF; GJS's TextDecoder
        // strips it when ignoreBOM is true, so check the raw bytes too.
        if (hasUtf8Bom(payload))
            throw new PluginError(
                'the manifest is not valid JSON: Unexpected UTF-8 BOM ' +
                '(decode using utf-8-sig): line 1 column 1 (char 0)');
        let text;
        try {
            text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(payload);
        } catch (error) {
            throw new PluginError(`the manifest is not valid JSON: ${error.message}`);
        }
        return this.lib.parseManifest(text);
    }

    // (manifest, null) for an installed, reviewed plugin, else (null, code).
    load(pluginId) {
        let path;
        try {
            path = manifestPath(pluginId);
        } catch (error) {
            if (error instanceof PluginError)
                return {manifest: null, error: 'no-plugin'};
            throw error;
        }
        const text = readText(path);
        if (text === null)
            return {manifest: null, error: 'no-plugin'};
        return this.lib.checkPlugin(pluginId, text, readText(grantsPath()));
    }

    installed() {
        const grants = readGrants();
        let names = [];
        try {
            const dir = Gio.File.new_for_path(pluginsDir());
            const entries = dir.enumerate_children(
                'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            let info;
            while ((info = entries.next_file(null)) !== null)
                names.push(info.get_name());
            entries.close(null);
        } catch (_error) {
            names = [];
        }
        names.sort();
        const result = [];
        for (const name of names) {
            if (!ID_RE.test(name))
                continue;
            const {manifest, error} = this.load(name);
            const grant = Object.hasOwn(grants, name) ? grants[name] : null;
            result.push({
                id: name,
                manifest,
                error,
                source: grant && typeof grant === 'object' ? (grant.source ?? '') : '',
            });
        }
        const sortName = item => (item.manifest ? item.manifest.name : item.id).toLowerCase();
        return result.sort((a, b) => {
            const left = sortName(a);
            const right = sortName(b);
            return left < right ? -1 : left > right ? 1 : 0;
        });
    }

    async _get(url, allowedHosts) {
        // Python refuses an address with userinfo before connecting: the
        // allow-list can never describe who the credentials belong to.
        try {
            const uri = GLib.Uri.parse(url, GLib.UriFlags.NONE);
            if (uri.get_user() !== null || uri.get_password() !== null)
                throw new PluginError(`could not reach ${url}`);
        } catch (error) {
            if (error instanceof PluginError)
                throw error;
            throw new PluginError(`could not reach ${url}`);
        }
        let status;
        let body;
        try {
            [status, body] = await this.http.soupFetch(this.session(), url, {allowedHosts});
        } catch (_error) {
            status = null;
            body = new Uint8Array();
        }
        if (status === this.http.BLOCKED)
            throw new PluginError('redirected to an undeclared host');
        if (status === null || status === undefined)
            throw new PluginError(`could not reach ${url}`);
        if (status >= 400)
            throw new PluginError(`${url} answered HTTP ${status}`);
        return body;
    }

    async readIndex(indexUrl = this.indexUrl) {
        let body;
        if (/^https?:\/\//.test(indexUrl)) {
            try {
                body = await this._get(indexUrl, [this.lib.urlHost(indexUrl)]);
            } catch (error) {
                if (error instanceof PluginError && error.message === 'redirected to an undeclared host')
                    throw error;
                throw new PluginError(`could not read the plugin index at ${indexUrl}`);
            }
        } else {
            const path = this.layouts.expandUser(indexUrl);
            body = readBytesOrThrow(path);
        }
        if (hasUtf8Bom(body))
            throw new PluginError('the plugin index is not valid JSON');
        let text;
        try {
            text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(body);
        } catch (_error) {
            throw new PluginError('the plugin index is not valid JSON');
        }
        return this.lib.parseIndex(text);
    }

    async fetch(source, indexUrl = this.indexUrl) {
        if (/^https?:\/\//.test(source)) {
            // Pin a direct manifest download to the host it was fetched from.
            return [await this._get(source, [this.lib.urlHost(source)]), source];
        }
        let path = this.layouts.expandUser(source);
        try {
            const type = Gio.File.new_for_path(path).query_file_type(
                Gio.FileQueryInfoFlags.NONE, null);
            if (type === Gio.FileType.DIRECTORY)
                path = GLib.build_filenamev([path, 'manifest.json']);
        } catch (_error) {
            // Missing: fall through to the index-id/error cases.
        }
        if (GLib.file_test(path, GLib.FileTest.IS_REGULAR))
            return [readBytesOrThrow(path, MAX_MANIFEST + 1), this.layouts.resolvePath(path)];
        if (ID_RE.test(source)) {
            const entry = (await this.readIndex(indexUrl)).find(item => item.id === source) ?? null;
            if (entry === null)
                throw new PluginError(`no plugin called ${source} in the index`);
            const payload = await this._get(entry.manifest, [this.lib.urlHost(entry.manifest)]);
            if (entry.sha256 && digest(payload) !== entry.sha256)
                throw new PluginError(`${source} does not match the index; try again later`);
            return [payload, `index:${source}`];
        }
        throw new PluginError(`not a file, address or plugin name: ${source}`);
    }

    async install(payload, source) {
        const manifest = this.parseManifest(payload);
        const path = manifestPath(manifest.id);
        const text = new TextDecoder().decode(payload);
        await this.io.makeDirectories(GLib.path_get_dirname(path));
        await this.io.writeTextAsync(path, text, 0o644);
        const grants = readGrants();
        grants[manifest.id] = {
            sha256: digest(payload),
            source,
            version: manifest.version,
            reviewed_at: Math.floor(Date.now() / 1000),
        };
        await writeGrants(this.io, grants);
        return manifest;
    }

    async remove(pluginId) {
        const folder = GLib.path_get_dirname(manifestPath(pluginId));
        const grants = readGrants();
        if (!GLib.file_test(folder, GLib.FileTest.IS_DIR) && !Object.hasOwn(grants, pluginId))
            throw new PluginError(`${pluginId} is not installed`);
        removeTree(folder);
        delete grants[pluginId];
        await writeGrants(this.io, grants);
        // A command approval belongs to this installation; a reinstall must be
        // approved again rather than inherit it.
        try {
            this.approvals.revoke(this.approvals.pluginApprovalId(pluginId));
        } catch (_error) {
            // Removal must not fail just because the approval store is
            // unwritable.
        }
    }

    reviewLines(manifest) {
        return this.lib.reviewLines(manifest);
    }

    permissionsChanged(oldManifest, newManifest) {
        return this.lib.permissionsChanged(oldManifest, newManifest);
    }

    review(manifest, heading) {
        print(heading);
        for (const line of this.reviewLines(manifest))
            print(`  ${line}`);
    }

    confirm(question, assumeYes) {
        if (assumeYes)
            return true;
        if (!stdinIsTty())
            throw new PluginError('rerun with --yes to accept these permissions');
        writeStdout(`${question} [y/N] `);
        const answer = readStdinLine().trim().toLowerCase();
        return answer === 'y' || answer === 'yes';
    }

    approveCommand(pluginId) {
        const {manifest, error} = this.load(pluginId);
        if (manifest === null) {
            const reason = {
                'no-plugin': 'not installed',
                'not-approved': 'changed since it was reviewed; run widgetry plugin update',
                'bad-reply': 'invalid manifest',
            }[error] ?? error;
            throw new PluginError(`${pluginId}: ${reason}`);
        }
        if (manifest.source.type !== 'command')
            throw new PluginError(`${pluginId} does not use a command source`);
        const argv = manifest.source.argv;
        print('Warning: this command runs on this computer with your user permissions;');
        print('it can read your files and secrets and use the network.');
        if (!this.approvals.approve(this.approvals.pluginApprovalId(pluginId), argv))
            throw new PluginError('could not save the approval');
        print(`Approved ${pluginId}: ${this.lib.formatArgv(argv)}`);
        return 0;
    }
}

// `widgetry plugin ...`; returns the exit status. PluginError is printed by
// cli.js like every other command error.
export async function runPlugin(manager, args) {
    const index = args.index || manager.indexUrl;
    if (args.pluginCommand === 'list') {
        const items = manager.installed();
        if (!items.length)
            print('No plugins installed. See: widgetry plugin available');
        for (const item of items) {
            if (item.manifest) {
                print(`${item.id}\t${item.manifest.version}\t${item.manifest.name}`);
            } else {
                const state = {
                    'not-approved': 'changed since it was reviewed; run widgetry plugin update',
                    'bad-reply': 'invalid manifest',
                }[item.error] ?? item.error;
                print(`${item.id}\t-\t(${state})`);
            }
        }
        return 0;
    }
    if (args.pluginCommand === 'available') {
        for (const entry of await manager.readIndex(index))
            print(`${entry.id}\t${entry.name}\t${entry.description}`);
        return 0;
    }
    if (args.pluginCommand === 'install') {
        const [payload, origin] = await manager.fetch(args.source, index);
        const manifest = manager.parseManifest(payload);
        manager.review(manifest, `Install ${manifest.id}?`);
        if (!manager.confirm('Install this plugin?', args.yes)) {
            print('Not installed');
            return 1;
        }
        const installed = await manager.install(payload, origin);
        print(`Installed ${installed.name}. Add it in Widgetry: Add Widget → Community Widget`);
        return 0;
    }
    if (args.pluginCommand === 'update') {
        const items = manager.installed();
        const wanted = args.ids.length ? new Set(args.ids) : new Set(items.map(item => item.id));
        const unknown = [...wanted].filter(id => !items.some(item => item.id === id));
        if (unknown.length)
            throw new PluginError(`not installed: ${unknown.sort().join(', ')}`);
        let status = 0;
        for (const item of items) {
            if (!wanted.has(item.id))
                continue;
            if (!item.source) {
                print(`${item.id}: no source recorded; reinstall it`);
                status = 1;
                continue;
            }
            // eslint-disable-next-line no-await-in-loop
            const [payload, origin] = await manager.fetch(updateSource(item.source), index);
            const manifest = manager.parseManifest(payload);
            if (manifest.id !== item.id) {
                throw new PluginError(
                    `${item.source} is now a different plugin (${manifest.id})`);
            }
            const old = item.manifest;
            const current = readBytesOrThrow(manifestPath(item.id));
            if (digest(payload) === digest(current) && old !== null) {
                print(`${item.id}: up to date (${manifest.version})`);
                continue;
            }
            if (old === null || manager.permissionsChanged(old, manifest)) {
                manager.review(manifest, `${item.id} asks for different access:`);
                if (!manager.confirm('Accept?', args.yes)) {
                    print(`${item.id}: not updated`);
                    status = 1;
                    continue;
                }
            }
            // eslint-disable-next-line no-await-in-loop
            await manager.install(payload, origin);
            print(`${item.id}: updated to ${manifest.version}`);
        }
        return status;
    }
    if (args.pluginCommand === 'remove') {
        await manager.remove(args.id);
        print(`Removed ${args.id}. Widgets that used it show 'Plugin not installed'.`);
        return 0;
    }
    if (args.pluginCommand === 'approve')
        return manager.approveCommand(args.id);
    return 2;
}