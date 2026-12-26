// The editor's form groups: the settings every widget has, and the type's
// options built from lib/optionspec.js. Every change becomes a store
// operation, saved at once. Rows are filled before their signals are
// connected, so building a form never writes.

import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import PangoCairo from 'gi://PangoCairo';

import {approve, isApproved} from '../lib/approvals.js';
import {ACCENTS, LIST_OPTIONS, MAX_LIST_ITEMS, SIZE_WIDTHS, TEXT_PATTERNS} from '../lib/config.js';
import {hasSecret, putSecret} from '../lib/credentials.js';
import {OPTION_SPEC} from '../lib/optionspec.js';
import {effectiveSettings, formatArgv, listPluginsSync, textSettingOk} from '../lib/plugins.js';
import {readTextAsync} from '../lib/io.js';
import {formatFixed, parseNetworkInterfaces} from '../lib/stats.js';
import {ops} from '../lib/store.js';
import {resolveZone} from '../lib/zones.js';

export const ANCHORS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
export const ANCHOR_LABELS = {
    'top-left': 'Top left', 'top-right': 'Top right', 'bottom-left': 'Bottom left', 'bottom-right': 'Bottom right',
};
const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,252}[A-Za-z0-9])?$/;
const MAX_ZONES = 6;

function group(title, description = null) {
    const result = new Adw.PreferencesGroup({title});
    if (description)
        result.set_description(description);
    return result;
}

function switchRow(title, active, onChange) {
    const row = new Adw.SwitchRow({title, active, use_markup: false});
    row.handlerId = row.connect('notify::active', () => onChange(row.get_active()));
    return row;
}

function comboRow(title, labels, selected, onChange) {
    const row = new Adw.ComboRow({title, model: Gtk.StringList.new(labels), use_markup: false});
    row.set_selected(Math.max(0, selected));
    row.connect('notify::selected', () => onChange(row.get_selected()));
    return row;
}

function spinRow(title, min, max, step, value, onChange, digits = 0) {
    const row = Adw.SpinRow.new_with_range(min, max, step);
    row.set_use_markup(false);
    row.set_title(title);
    row.set_digits(digits);
    row.set_value(Math.max(min, Math.min(max, value)));
    row.connect('notify::value', () => onChange(row.get_value()));
    return row;
}

// An entry that saves on Enter/apply (onApply, which may toast about bad
// input) and, with `live`, also while typing: ctx.later debounces it, the
// window flushes it on close, and invalid text is simply not saved yet.
function entryRow(title, text, onApply, live = null) {
    const row = new Adw.EntryRow({title, show_apply_button: true, use_markup: false});
    row.set_text(text);
    row.connect('apply', () => {
        live?.ctx.cancel(live.key);
        onApply(row.get_text());
    });
    if (live)
        row.connect('changed', () => live.ctx.later(live.key, () => live.save(row.get_text())));
    return row;
}

// The address or account a secret is tied to (see lib/credentials.js).
function secretBound(options, row) {
    return row.bound ?? row.bind.map(name => String(options[name])).join('|');
}

function expandHome(path) {
    return path === '~' || path.startsWith('~/') ? GLib.get_home_dir() + path.slice(1) : path;
}

// The interface names /proc/net/dev reports, shown under the interfaces
// list. The read is best-effort: no names simply means no hint. A row whose
// editor page has gone (or whose window is closing) is never touched.
function interfaceHint(row, subtitle, ctx) {
    if (ctx.disposed())
        return;
    readTextAsync('/proc/net/dev').then(text => {
        const names = parseNetworkInterfaces(text ?? '');
        const update = () => {
            if (ctx.disposed() || !row.get_root())
                return false;
            subtitle.set_text(names.length ? `Detected: ${names.join(', ')}` : 'No interfaces detected');
            return true;
        };
        if (update())
            return;
        // The read can finish while the page is still being pushed. Update
        // when the row is mapped; a page that was closed never maps, and the
        // disposal check above still applies when it does.
        const handler = row.connect('map', () => {
            row.disconnect(handler);
            update();
        });
    });
}

function validTitle(text) {
    const title = text.trim();
    return title && [...title].length <= 80 ? title : null;
}

function validPath(text) {
    const path = text.trim();
    return path.startsWith('/') && [...path].length <= 512 ? path : null;
}

// Installed Pango families, sorted by name. A config may name a family from
// another machine; the caller keeps it selectable rather than replacing it.
function installedFontFamilies() {
    try {
        const families = PangoCairo.FontMap.get_default().list_families();
        return [...new Set(families.map(family => family.get_name()))]
            .sort((a, b) => a.localeCompare(b));
    } catch (_error) {
        return [];
    }
}

// ctx: {apply(op) -> bool, toast(message), zones: string[], monitors: number}
export function commonGroups(widget, ctx) {
    const id = widget.id;
    const set = (key, value) => key === 'anchor' && ctx.anchor
        ? ctx.anchor(id, value)
        : ctx.apply(ops.setField(id, key, value));
    const identity = group('Widget');
    identity.add(entryRow('Title', widget.title, text => {
        const title = validTitle(text);
        if (!title) {
            ctx.toast('A title needs 1 to 80 characters');
            return;
        }
        set('title', title);
    }, {ctx, key: `${id}:title`, save: text => {
        const title = validTitle(text);
        if (title)
            set('title', title);
    }}));
    const enabled = switchRow('Show on desktop', widget.enabled, value => set('enabled', value));
    identity.enabledRow = enabled;
    identity.add(enabled);

    const placement = group('Placement', 'Margins are measured from the selected corner of the display.');
    const displays = Math.max(ctx.monitors, widget.monitor + 1);
    placement.add(comboRow('Display', [...Array(displays).keys()].map(index => `Display ${index + 1}`),
        widget.monitor, index => set('monitor', index)));
    placement.add(comboRow('Corner', ANCHORS.map(anchor => ANCHOR_LABELS[anchor]), ANCHORS.indexOf(widget.anchor),
        index => set('anchor', ANCHORS[index])));
    placement.add(entryRow('Stack (optional)', widget.stack ?? '', text =>
        set('stack', text.trim() || null)));
    placement.add(spinRow('Rotate stack (seconds, 0 = off)', 0, 3600, 5,
        widget.stack_rotate ?? 0, value => set('stack_rotate', Math.round(value))));
    const sizes = ['small', 'medium', 'large'];
    placement.add(comboRow('Size', ['Custom', 'Small', 'Medium', 'Large'],
        widget.size ? sizes.indexOf(widget.size) + 1 : 0,
        index => {
            const size = index === 0 ? null : sizes[index - 1];
            ctx.apply(config => {
                const target = config.widgets.find(item => item.id === id);
                if (!target)
                    return false;
                target.size = size;
                if (size)
                    target.width = SIZE_WIDTHS[size];
                return true;
            });
        }));
    // The model's ranges (wider than the Python editor's spin buttons), so a
    // value set elsewhere is shown as it is and not clamped on the first step.
    placement.add(spinRow('Horizontal margin', 0, 8192, 4, widget.x, value => set('x', Math.round(value))));
    placement.add(spinRow('Vertical margin', 0, 8192, 4, widget.y, value => set('y', Math.round(value))));
    placement.add(spinRow('Width', 140, 640, 10, widget.width, value => set('width', Math.round(value))));
    placement.add(spinRow('Refresh interval (seconds)', 0.25, 86400, 0.25, widget.refresh,
        value => set('refresh', Math.round(value * 100) / 100), 2));

    // Per-widget overrides; absent fields inherit the global Appearance page.
    const appearance = ctx.appearance ?? {accent: 'blue', opacity: 0.9};
    const look = group('Appearance', 'Overrides for this widget. The global defaults are on the Appearance page.');
    const custom = widget.accent != null || widget.opacity != null;
    const setLook = (accent, opacity) => ctx.apply(config => {
        const target = config.widgets.find(item => item.id === id);
        if (!target)
            return false;
        if (accent === null)
            delete target.accent;
        else
            target.accent = accent;
        if (opacity === null)
            delete target.opacity;
        else
            target.opacity = opacity;
        return true;
    });
    look.add(switchRow('Custom appearance', custom, value => {
        if (value) {
            setLook(widget.accent ?? appearance.accent, widget.opacity ?? appearance.opacity);
        } else {
            setLook(null, null);
        }
        ctx.refresh?.();
    }));
    const accent = comboRow('Accent', ['Use global', ...ACCENTS.map(name => name[0].toUpperCase() + name.slice(1))],
        widget.accent == null ? 0 : ACCENTS.indexOf(widget.accent) + 1,
        index => {
            const current = ctx.current(id);
            setLook(index === 0 ? null : ACCENTS[index - 1],
                current?.opacity == null ? null : current.opacity);
        });
    accent.set_sensitive(custom);
    look.add(accent);
    const opacity = spinRow('Opacity', 0.25, 1, 0.05,
        widget.opacity ?? appearance.opacity,
        value => {
            const current = ctx.current(id);
            setLook(current?.accent == null ? null : current.accent,
                Math.round(value * 100) / 100);
        });
    opacity.set_sensitive(custom);
    look.add(opacity);

    // Per-widget font; absent fields inherit the default family and size.
    const font = group('Font', 'Overrides the typeface for this widget. The default is the desktop font.');
    const currentFamily = widget.font_family ?? null;
    const families = installedFontFamilies();
    const familyLabels = ['Default'];
    const familyValues = [null];
    // A family installed only on another machine must survive opening the
    // editor: show it, selected, and do not write unless the user picks
    // another entry.
    if (currentFamily !== null && !families.includes(currentFamily)) {
        familyLabels.push(`${currentFamily} (not installed)`);
        familyValues.push(currentFamily);
    }
    for (const name of families) {
        familyLabels.push(name);
        familyValues.push(name);
    }
    const selectedFamily = Math.max(0, familyValues.indexOf(currentFamily));
    font.add(comboRow('Font family', familyLabels, selectedFamily, index => {
        const value = familyValues[index] ?? null;
        const current = ctx.current?.(id)?.font_family ?? null;
        if (value === current)
            return; // includes the synthetic "not installed" entry
        set('font_family', value);
    }));
    const currentScale = ctx.current?.(id)?.font_scale ?? widget.font_scale ?? 1;
    font.add(spinRow('Font size', 50, 200, 5, Math.round(currentScale * 100), value => {
        const percent = Math.max(50, Math.min(200, Math.round(value)));
        const next = percent === 100 ? null : percent / 100;
        const current = ctx.current?.(id)?.font_scale ?? null;
        if ((current ?? null) === next)
            return;
        set('font_scale', next);
    }));
    return [identity, placement, look, font];
}

// City names where they resolve back to the same zone, else the full name
// ("Brazil/West" would otherwise come back as Australia/West).
function zonesText(zones, known) {
    return zones.map(zone => {
        const city = zone.split('/').pop().replaceAll('_', ' ');
        return !known.length || resolveZone(city, known) === zone ? city : zone;
    }).join(', ');
}

// The type's options group, or null for types without options.
export function optionsGroup(widget, ctx) {
    const spec = OPTION_SPEC[widget.type];
    const rows = spec.rows.filter(row => !row.hidden);
    if (!rows.length)
        return null;
    const id = widget.id;
    const options = widget.options;
    const setOption = (key, value) => ctx.apply(ops.setOption(id, key, value));
    const result = group('Options', spec.description ?? null);
    let hostRow = null;
    for (const row of rows) {
        switch (row.kind) {
        case 'switch':
            result.add(switchRow(row.label, options[row.key], value => setOption(row.key, value)));
            break;
        case 'choice': {
            const values = row.choices.map(([value]) => value);
            let reverting = false;
            const combo = comboRow(row.label, row.choices.map(([, label]) => label), values.indexOf(options[row.key]),
                index => {
                    if (reverting)
                        return;
                    const value = values[index];
                    if (widget.type === 'netperf' && row.key === 'target') {
                        hostRow?.set_sensitive(value === 'custom');
                        if (value === 'custom' && !ctx.current(id)?.options.host) {
                            ctx.toast('Enter a host name, then press Enter');
                            // Show what is saved; the host row sets "custom".
                            reverting = true;
                            combo.set_selected(values.indexOf(ctx.current(id)?.options.target ?? 'gateway'));
                            reverting = false;
                            return;
                        }
                    }
                    setOption(row.key, value);
                });
            result.add(combo);
            break;
        }
        case 'int':
            result.add(spinRow(row.label, row.min, row.max, 1, options[row.key],
                value => setOption(row.key, Math.round(value))));
            break;
        case 'text': {
            const pattern = TEXT_PATTERNS[row.key]?.[0];
            const valid = text => !pattern || text === '' || pattern.test(text);
            const clean = text => (pattern ? text.trim() : text);
            result.add(entryRow(row.label, options[row.key], text => {
                if (!valid(clean(text))) {
                    ctx.toast(row.invalid ?? `Enter ${TEXT_PATTERNS[row.key][1]}`);
                    return;
                }
                setOption(row.key, clean(text));
            }, {ctx, key: `${id}:${row.key}`, save: text => {
                if (valid(clean(text)))
                    setOption(row.key, clean(text));
            }}));
            break;
        }
        case 'list': {
            const [pattern] = LIST_OPTIONS[row.key];
            const label = new Gtk.Label({label: row.label, xalign: 0, css_classes: ['caption-heading']});
            const view = new Gtk.TextView({
                monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR,
                left_margin: 8, right_margin: 8, top_margin: 8, bottom_margin: 8,
            });
            view.update_property([Gtk.AccessibleProperty.LABEL], [row.label]);
            const buffer = view.get_buffer();
            buffer.set_text((options[row.key] || []).join('\n'), -1);
            buffer.connect('changed', () => ctx.later(`${id}:${row.key}`, () => {
                const items = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false)
                    .split('\n').map(line => line.trim()).filter(line => line && pattern.test(line))
                    .slice(0, MAX_LIST_ITEMS);
                if (JSON.stringify(items) !== JSON.stringify(ctx.current(id)?.options[row.key]))
                    setOption(row.key, items);
            }));
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
            box.append(label);
            if (row.key === 'interfaces') {
                const subtitle = new Gtk.Label({
                    xalign: 0, wrap: true, css_classes: ['caption', 'dim-label'],
                });
                box.append(subtitle);
                interfaceHint(box, subtitle, ctx);
            }
            box.append(new Gtk.Frame({child: view}));
            result.add(box);
            break;
        }
        case 'multiline': {
            const view = new Gtk.TextView({
                monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR,
                left_margin: 8, right_margin: 8, top_margin: 8, bottom_margin: 8,
            });
            const buffer = view.get_buffer();
            buffer.set_text(options[row.key], -1);
            buffer.connect('changed', () => ctx.later(`${id}:${row.key}`, () => {
                setOption(row.key, buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false));
            }));
            result.add(new Gtk.Frame({child: view}));
            break;
        }
        case 'argv': {
            const view = new Gtk.TextView({
                monospace: true, wrap_mode: Gtk.WrapMode.WORD_CHAR,
                left_margin: 8, right_margin: 8, top_margin: 8, bottom_margin: 8,
            });
            const buffer = view.get_buffer();
            buffer.set_text((options.argv || []).join('\n'), -1);
            buffer.connect('changed', () => ctx.later(`${id}:argv`, () => {
                const argv = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false)
                    .split('\n').filter(line => line.trim()).slice(0, 16);
                if (!argv.length)
                    return;
                setOption('argv', argv);
                result._approvalRow?.set_subtitle(
                    isApproved(id, argv) ? 'Approved' : 'Not approved');
            }));
            result.add(new Gtk.Frame({child: view}));
            break;
        }
        case 'approval': {
            const approvalRow = new Adw.ActionRow({title: 'Approval'});
            const update = () => {
                const argv = ctx.current(id)?.options.argv ?? [];
                approvalRow.set_subtitle(isApproved(id, argv) ? 'Approved' : 'Not approved');
            };
            const button = new Gtk.Button({label: 'Approve', valign: Gtk.Align.CENTER});
            button.connect('clicked', () => {
                const argv = ctx.current(id)?.options.argv ?? [];
                if (!argv.length) {
                    ctx.toast('Add the command and its arguments first');
                    return;
                }
                const dialog = new Adw.AlertDialog({
                    heading: 'Approve this command?',
                    body: 'It runs without a shell, with a time limit and bounded output.',
                });
                dialog.add_response('cancel', 'Cancel');
                dialog.add_response('approve', 'Approve');
                dialog.set_response_appearance('approve', Adw.ResponseAppearance.SUGGESTED);
                dialog.set_default_response('cancel');
                dialog.set_close_response('cancel');
                dialog.set_extra_child(new Gtk.Label({
                    label: JSON.stringify(argv, null, 2),
                    xalign: 0,
                    selectable: true,
                    css_classes: ['monospace'],
                }));
                dialog.connect('response', (_dialog, response) => {
                    if (response === 'approve') {
                        ctx.toast(approve(id, argv) ? 'Command approved' : 'Could not save the approval');
                        update();
                    }
                    dialog.destroy();
                });
                ctx.present(dialog);
            });
            approvalRow.add_suffix(button);
            result._approvalRow = approvalRow;
            result.add(approvalRow);
            update();
            break;
        }
        case 'path':
            result.add(entryRow(row.label, options[row.key], text => {
                const path = validPath(text);
                if (!path) {
                    ctx.toast(row.invalid);
                    return;
                }
                setOption(row.key, path);
            }, {ctx, key: `${id}:${row.key}`, save: text => {
                const path = validPath(text);
                if (path)
                    setOption(row.key, path);
            }}));
            break;
        case 'host':
            hostRow = entryRow(row.label, options[row.key], text => {
                const host = text.trim();
                if (!HOST_PATTERN.test(host)) {
                    ctx.toast(row.invalid); // never hand ping something that looks like an option
                    return;
                }
                ctx.apply(config => {
                    const target = config.widgets.find(item => item.id === id);
                    if (!target)
                        return false;
                    target.options.host = host;
                    target.options.target = 'custom';
                    return true;
                });
            });
            hostRow.set_sensitive(options.target === 'custom');
            result.add(hostRow);
            break;
        case 'zones':
            result.add(entryRow(row.label, zonesText(options.zones, ctx.zones), text => {
                const names = text.split(',').map(part => part.trim()).filter(Boolean);
                const resolved = names.map(name => resolveZone(name, ctx.zones));
                const unknown = names.filter((_name, index) => resolved[index] === null);
                if (unknown.length) {
                    ctx.toast(`Unknown city or time zone: ${unknown.join(', ')}`);
                    return;
                }
                if (!resolved.length) {
                    ctx.toast('Add at least one city');
                    return;
                }
                if (resolved.length > MAX_ZONES) {
                    ctx.toast(`Up to ${MAX_ZONES} cities fit on one card`);
                    return;
                }
                setOption('zones', resolved);
            }));
            break;
        case 'place':
            for (const placeRow of placeRows(widget, row, ctx))
                result.add(placeRow);
            break;
        case 'server':
            result.add(entryRow(row.label, options[row.key], text => {
                const host = text.trim();
                if (host && !HOST_PATTERN.test(host)) {
                    ctx.toast(row.invalid);
                    return;
                }
                setOption(row.key, host);
            }));
            break;
        case 'file':
            result.add(fileRow(row, options[row.key], path => {
                const [pattern] = TEXT_PATTERNS[row.key];
                if (path && !pattern.test(path)) {
                    ctx.toast(row.invalid);
                    return false;
                }
                return setOption(row.key, path);
            }, ctx));
            break;
        case 'secret':
            result.add(secretRow(row, ctx.current(id) ?? widget, ctx));
            break;
        case 'plugin':
            for (const pluginRow of pluginRows(widget, ctx))
                result.add(pluginRow);
            break;
        }
    }
    return result;
}

// A choice of reviewed plugins, then the chosen plugin's settings.
function pluginRows(widget, ctx) {
    const id = widget.id;
    const available = ctx.plugins ? ctx.plugins() : listPluginsSync();
    const current = widget.options.plugin;
    if (!available.length) {
        return [new Adw.ActionRow({
            title: 'No plugins installed', subtitle: 'Install one with: widgetry plugin install hacker-news',
            use_markup: false, subtitle_selectable: true,
        })];
    }
    const ids = available.map(manifest => manifest.id);
    const labels = available.map(manifest => manifest.name);
    if (!ids.includes(current)) {
        ids.unshift(current);
        labels.unshift(current ? `${current} (not installed)` : 'Choose a plugin');
    }
    const rows = [comboRow('Plugin', labels, ids.indexOf(current), index => {
        const chosen = ids[index];
        const manifest = available.find(item => item.id === chosen);
        if (!manifest || chosen === ctx.current(id)?.options.plugin)
            return;
        const names = available.map(item => item.name);
        const applied = ctx.apply(config => {
            const target = config.widgets.find(item => item.id === id);
            if (!target)
                return false;
            target.options.plugin = chosen;
            target.options.settings = {};
            if (target.title === 'Community Widget' || names.includes(target.title))
                target.title = manifest.name;
            target.refresh = Math.max(manifest.refresh, 60);
            return true;
        });
        if (applied !== false)
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                ctx.refresh();
                return GLib.SOURCE_REMOVE;
            });
    })];
    const manifest = available.find(item => item.id === current);
    if (!manifest)
        return rows;
    let source;
    if (manifest.source.type === 'http-json')
        source = `Fetches ${manifest.source.url}`;
    else if (manifest.source.type === 'file')
        source = `Reads ${manifest.source.path}`;
    else
        source = `Runs ${formatArgv(manifest.source.argv)}; runs with your user permissions ` +
            'and can read your files and secrets and use the network';
    const about = new Adw.ActionRow({use_markup: false, subtitle_lines: 4});
    // Set after use_markup: addresses contain "&".
    about.set_title(`${manifest.name} ${manifest.version}`);
    about.set_subtitle([manifest.description, source].filter(Boolean).join('; '));
    rows.push(about);
    const values = effectiveSettings(manifest, widget.options.settings);
    const store = (key, value) => ctx.apply(ops.setOption(id, 'settings',
        {...ctx.current(id)?.options.settings ?? {}, [key]: value}));
    for (const setting of manifest.settings) {
        const {key, kind, label} = setting;
        if (kind === 'switch') {
            rows.push(switchRow(label, values[key], value => store(key, value)));
        } else if (kind === 'int') {
            rows.push(spinRow(label, setting.min, setting.max, 1, values[key], value => store(key, Math.round(value))));
        } else if (kind === 'choice') {
            rows.push(comboRow(label, setting.choices.map(([, text]) => text),
                setting.choices.findIndex(([value]) => value === values[key]),
                index => store(key, setting.choices[index][0])));
        } else {
            rows.push(entryRow(label, values[key], text => {
                const value = text.trim();
                if (!textSettingOk(setting, value)) {
                    ctx.toast(`${label}: not a valid value`);
                    return;
                }
                store(key, value);
            }));
        }
    }
    return rows;
}

// A path entry with a file chooser button. onPath returns whether it saved.
function fileRow(row, value, onPath, ctx) {
    const entry = entryRow(row.label, value, text => onPath(expandHome(text.trim())));
    const button = new Gtk.Button({
        icon_name: row.folder ? 'folder-open-symbolic' : 'document-open-symbolic',
        tooltip_text: row.folder ? 'Choose a folder' : 'Choose a file',
        valign: Gtk.Align.CENTER, css_classes: ['flat'],
    });
    button.connect('clicked', () => {
        const dialog = new Gtk.FileDialog({title: row.label, modal: true});
        const open = row.folder ? 'select_folder' : 'open';
        dialog[open](entry.get_root(), null, (source, result) => {
            let file;
            try {
                file = source[`${open}_finish`](result);
            } catch (_error) {
                return; // cancelled
            }
            const path = file?.get_path();
            if (path && !ctx.disposed?.() && onPath(path))
                entry.set_text(path);
        });
    });
    entry.add_suffix(button);
    return entry;
}

// A password row whose value goes to lib/credentials.js, never config.json.
function secretRow(row, widget, ctx) {
    const entry = new Adw.PasswordEntryRow({show_apply_button: true, use_markup: false});
    const update = () => {
        const current = ctx.current(widget.id) ?? widget;
        entry.set_title(hasSecret(current.id, row.key, secretBound(current.options, row))
            ? `${row.label} (saved)` : row.label);
    };
    entry.connect('apply', () => {
        const current = ctx.current(widget.id) ?? widget;
        const value = entry.get_text();
        if (!putSecret(current.id, row.key, value, secretBound(current.options, row))) {
            ctx.toast(`Could not save the ${row.label.toLowerCase()}`);
            return;
        }
        entry.set_text('');
        update();
        ctx.toast(value ? `${row.label} saved` : `${row.label} removed`);
        ctx.refresh?.();
    });
    update();
    return entry;
}

// The current city, and a search row whose results open a chooser. The
// search is cancelled (and its result ignored) if the window closes.
function placeRows(widget, row, ctx) {
    const options = widget.options;
    const current = new Adw.ActionRow({
        title: row.label, use_markup: false,
        subtitle: options.location || (options.latitude === null ? 'Not set' : 'Unnamed place'),
    });
    const search = new Adw.EntryRow({title: 'Search for a city', show_apply_button: true, use_markup: false});
    search.connect('apply', () => {
        const query = search.get_text().trim();
        search.set_sensitive(false);
        ctx.search(query).then(places => {
            if (ctx.disposed())
                return;
            search.set_sensitive(true);
            if (!places.length) {
                ctx.toast(`No place called “${query}” was found`);
                return;
            }
            const chooser = new Adw.AlertDialog({heading: 'Choose a place', body: `Results for “${query}”`});
            chooser.add_response('cancel', 'Cancel');
            places.slice(0, 6).forEach((place, index) => chooser.add_response(`place-${index}`, place.label));
            chooser.set_close_response('cancel');
            chooser.connect('response', (_dialog, response) => {
                const match = /^place-(\d+)$/.exec(response);
                if (match)
                    ctx.apply(setPlace(widget.id, places[Number(match[1])]));
            });
            ctx.present(chooser);
        }, error => {
            if (ctx.disposed())
                return;
            search.set_sensitive(true);
            ctx.toast(`Could not look up “${query}”: ${error.message}`);
        });
    });
    return [current, search];
}

// The Python editor's set_weather_place: name and coordinates (4 decimals).
export function setPlace(id, place) {
    return config => {
        const widget = config.widgets.find(item => item.id === id);
        if (!widget)
            return false;
        Object.assign(widget.options, {
            location: [...place.name].slice(0, 120).join(''),
            // Python's round(x, 4) (exact binary value; Math.round differs).
            latitude: Number(formatFixed(place.latitude, 4)),
            longitude: Number(formatFixed(place.longitude, 4)),
        });
        return true;
    };
}

