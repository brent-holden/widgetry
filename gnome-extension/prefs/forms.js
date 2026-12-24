// The editor's form groups: the settings every widget has, and the type's
// options built from lib/optionspec.js. Every change becomes a store
// operation, saved at once. Rows are filled before their signals are
// connected, so building a form never writes.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk?version=4.0';

import {OPTION_SPEC} from '../lib/optionspec.js';
import {formatFixed} from '../lib/stats.js';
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
    row.connect('notify::active', () => onChange(row.get_active()));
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

function entryRow(title, text, onApply) {
    const row = new Adw.EntryRow({title, show_apply_button: true, use_markup: false});
    row.set_text(text);
    row.connect('apply', () => onApply(row.get_text()));
    return row;
}

// ctx: {apply(op) -> bool, toast(message), zones: string[], monitors: number}
export function commonGroups(widget, ctx) {
    const id = widget.id;
    const set = (key, value) => ctx.apply(ops.setField(id, key, value));
    const identity = group('Widget');
    identity.add(entryRow('Title', widget.title, text => {
        const title = text.trim();
        if (!title || [...title].length > 80) {
            ctx.toast('A title needs 1 to 80 characters');
            return;
        }
        set('title', title);
    }));
    identity.add(switchRow('Show on desktop', widget.enabled, value => set('enabled', value)));

    const placement = group('Placement', 'Margins are measured from the selected corner of the display.');
    const displays = Math.max(ctx.monitors, widget.monitor + 1);
    placement.add(comboRow('Display', [...Array(displays).keys()].map(index => `Display ${index + 1}`),
        widget.monitor, index => set('monitor', index)));
    placement.add(comboRow('Corner', ANCHORS.map(anchor => ANCHOR_LABELS[anchor]), ANCHORS.indexOf(widget.anchor),
        index => set('anchor', ANCHORS[index])));
    placement.add(spinRow('Horizontal margin', 0, 4096, 4, widget.x, value => set('x', Math.round(value))));
    placement.add(spinRow('Vertical margin', 0, 4096, 4, widget.y, value => set('y', Math.round(value))));
    placement.add(spinRow('Width', 140, 640, 10, widget.width, value => set('width', Math.round(value))));
    placement.add(spinRow('Refresh interval (seconds)', 0.25, 3600, 0.25, widget.refresh,
        value => set('refresh', Math.round(value * 100) / 100), 2));
    return [identity, placement];
}

function zonesText(zones) {
    return zones.map(zone => zone.split('/').pop().replaceAll('_', ' ')).join(', ');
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
            result.add(comboRow(row.label, row.choices.map(([, label]) => label), values.indexOf(options[row.key]),
                index => {
                    const value = values[index];
                    if (widget.type === 'netperf' && row.key === 'target') {
                        hostRow?.set_sensitive(value === 'custom');
                        if (value === 'custom' && !ctx.current(id)?.options.host) {
                            ctx.toast('Enter a host name, then press Enter');
                            return;
                        }
                    }
                    setOption(row.key, value);
                }));
            break;
        }
        case 'int':
            result.add(spinRow(row.label, row.min, row.max, 1, options[row.key],
                value => setOption(row.key, Math.round(value))));
            break;
        case 'text':
            result.add(entryRow(row.label, options[row.key], text => setOption(row.key, text)));
            break;
        case 'path':
            result.add(entryRow(row.label, options[row.key], text => {
                const path = text.trim();
                if (!path.startsWith('/') || [...path].length > 512) {
                    ctx.toast(row.invalid);
                    return;
                }
                setOption(row.key, path);
            }));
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
            result.add(entryRow(row.label, zonesText(options.zones), text => {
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
        }
    }
    return result;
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

