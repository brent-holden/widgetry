// Per-widget fonts: schema, renderer font context, and measurement.
import Cairo from 'cairo';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';

import {actionAt, actionAtFor, actionTargets, actionTargetsFor, cardHeight} from '../../gnome-extension/lib/cards.js';
import {defaultConfig, normalizeConfig, validateConfig} from '../../gnome-extension/lib/config.js';
import {
    drawCard, fontFor, makeLayout, measure, paletteFor, withFont, zoomFor,
} from '../../gnome-extension/lib/render.js';
import {assert, assertEqual, describe, it} from './harness.js';

const zoneExists = name => GLib.TimeZone.new_identifier(name) !== null;
const appearance = {theme: 'dark', accent: 'blue', opacity: 0.9};

function config(widget) {
    return {schema_version: 1, appearance: {}, widgets: [widget]};
}

function widget(extra = {}) {
    return {id: 'w', type: 'clock', title: 'Clock', ...extra};
}

function textModel(text = 'A note that wraps over several lines when the font grows.') {
    return {
        kind: 'note', title: 'Note', layout: 'text', value: text,
        primary: '', secondary: '', fraction: null, history: [],
    };
}

describe('font config', () => {
    it('keeps valid font fields and drops invalid ones leniently', () => {
        const [kept] = normalizeConfig(config(widget({
            font_family: 'Cantarell', font_scale: 1.25,
        }))).widgets;
        assertEqual([kept.font_family, kept.font_scale], ['Cantarell', 1.25]);

        const [empty] = normalizeConfig(config(widget({font_family: ''}))).widgets;
        assert(!('font_family' in empty));
        assert(!('font_scale' in empty));

        for (const bad of [
            {font_family: 'F'.repeat(101)},
            {font_family: 'Bad\nFamily'},
            {font_family: 'Bad­Family'},
            {font_family: 5},
            {font_scale: 0.49},
            {font_scale: 2.01},
            {font_scale: '1.0'},
        ]) {
            const [clean] = normalizeConfig(config(widget(bad))).widgets;
            assert(!('font_family' in clean) && !('font_scale' in clean), JSON.stringify(bad));
        }
    });

    it('rejects invalid font fields strictly', () => {
        assert(validateConfig(config(widget({font_family: 'Inter', font_scale: 2})), zoneExists).ok);
        assert(validateConfig(config(widget({font_family: ''})), zoneExists).ok);
        for (const bad of [
            {font_family: 'F'.repeat(101)},
            {font_family: 'Bad\nFamily'},
            {font_family: 'Bad­Family'},
            {font_family: 5},
            {font_scale: 0.49},
            {font_scale: 2.01},
            {font_scale: '1.0'},
            {font_scale: true},
        ]) {
            assert(!validateConfig(config(widget(bad)), zoneExists).ok, JSON.stringify(bad));
        }
        const empty = validateConfig(config(widget({font_family: ''})), zoneExists);
        assert(empty.ok);
        assert(!('font_family' in empty.config.widgets[0]));
    });

    it('omits null font fields from normalized widgets', () => {
        const [plain] = normalizeConfig(config(widget())).widgets;
        assert(!('font_family' in plain) && !('font_scale' in plain));
        assertEqual(defaultConfig().widgets.every(item =>
            !('font_family' in item) && !('font_scale' in item)), true);
        for (const fields of [{font_family: null}, {font_scale: null},
            {font_family: null, font_scale: null}]) {
            const [clean] = normalizeConfig(config(widget(fields))).widgets;
            assert(!('font_family' in clean) && !('font_scale' in clean),
                JSON.stringify(fields));
            const strict = validateConfig(config(widget(fields)), zoneExists);
            assert(strict.ok, JSON.stringify(fields));
            assert(!('font_family' in strict.config.widgets[0]) &&
                !('font_scale' in strict.config.widgets[0]), JSON.stringify(fields));
        }
    });

    it('counts font family length in Unicode code points', () => {
        for (const [value, accepted] of [
            ['F'.repeat(100), true],
            ['F'.repeat(101), false],
            ['é'.repeat(100), true],
            ['é'.repeat(101), false],
            ['😀'.repeat(100), true],
            ['😀'.repeat(101), false],
        ]) {
            const [clean] = normalizeConfig(config(widget({font_family: value}))).widgets;
            assertEqual('font_family' in clean, accepted,
                `${[...value].length} code points, lenient`);
            assertEqual(validateConfig(config(widget({font_family: value})), zoneExists).ok,
                accepted, `${[...value].length} code points, strict`);
        }
    });

    it('rejects Unicode control and format characters in font families', () => {
        // Cc and Cf samples, including the ones that look like ordinary text.
        for (const char of ['\u0000', '\u001f', '\u007f', '\u0085', '\u00ad',
            '\u061c', '\u180e', '\u200b', '\u202e', '\u2060', '\ufeff']) {
            const value = `A${char}B`;
            const label = `U+${char.codePointAt(0).toString(16).padStart(4, '0')}`;
            const [clean] = normalizeConfig(config(widget({font_family: value}))).widgets;
            assert(!('font_family' in clean), `${label} lenient`);
            assert(!validateConfig(config(widget({font_family: value})), zoneExists).ok,
                `${label} strict`);
        }
        // Other categories (letters, marks, numbers, punctuation, spaces,
        // symbols and emoji) are printable for this schema.
        for (const value of ['Cantarell', 'É', '中文', 'Á', 'A B',
            'serif', 'Font-1_2', '😀']) {
            const [clean] = normalizeConfig(config(widget({font_family: value}))).widgets;
            assertEqual(clean.font_family, value, `${value} lenient`);
            const strict = validateConfig(config(widget({font_family: value})), zoneExists);
            assert(strict.ok, `${value} strict`);
            assertEqual(strict.config.widgets[0].font_family, value, `${value} strict`);
        }
    });

    it('drops non-finite font scales leniently and rejects them strictly', () => {
        for (const value of [NaN, Infinity, -Infinity]) {
            const [clean] = normalizeConfig(config(widget({font_scale: value}))).widgets;
            assert(!('font_scale' in clean), String(value));
            assert(!validateConfig(config(widget({font_scale: value})), zoneExists).ok,
                String(value));
        }
        assertEqual(fontFor({font_scale: NaN}), null);
        assertEqual(fontFor({font_scale: Infinity}), null);
    });

    it('agrees between lenient normalization and strict validation', () => {
        const cases = [
            ['family', {font_family: 'Cantarell'}, true],
            ['family empty', {font_family: ''}, true],
            ['family null', {font_family: null}, true],
            ['family 100 code points', {font_family: '😀'.repeat(100)}, true],
            ['family 101 code points', {font_family: '😀'.repeat(101)}, false],
            ['family number', {font_family: 5}, false],
            ['family newline', {font_family: 'Bad\nFamily'}, false],
            ['family soft hyphen', {font_family: 'Bad­Family'}, false],
            ['scale', {font_scale: 1.25}, true],
            ['scale min', {font_scale: 0.5}, true],
            ['scale max', {font_scale: 2}, true],
            ['scale null', {font_scale: null}, true],
            ['scale too small', {font_scale: 0.49}, false],
            ['scale too big', {font_scale: 2.01}, false],
            ['scale string', {font_scale: '1.0'}, false],
            ['scale true', {font_scale: true}, false],
            ['scale false', {font_scale: false}, false],
            ['scale NaN', {font_scale: NaN}, false],
            ['scale Infinity', {font_scale: Infinity}, false],
            ['both', {font_family: 'Inter', font_scale: 1.5}, true],
        ];
        for (const [label, fields, accepted] of cases) {
            const [clean] = normalizeConfig(config(widget(fields))).widgets;
            const strict = validateConfig(config(widget(fields)), zoneExists);
            assertEqual(strict.ok, accepted, `${label} strict verdict`);
            for (const key of ['font_family', 'font_scale']) {
                const expected = accepted && Object.hasOwn(fields, key) &&
                    fields[key] !== '' && fields[key] !== null ? fields[key] : null;
                assertEqual(clean[key] ?? null, expected, `${label} lenient ${key}`);
                if (accepted) {
                    assertEqual(strict.config.widgets[0][key] ?? null, expected,
                        `${label} strict ${key}`);
                }
            }
            if (!accepted) {
                assert(!('font_family' in clean) && !('font_scale' in clean),
                    `${label} should be dropped leniently`);
            }
        }
    });
});

describe('font rendering', () => {
    it('describes the widget font, or null when inherited', () => {
        assertEqual(fontFor({}), null);
        assertEqual(fontFor({font_family: 'Cantarell'}), {family: 'Cantarell', scale: 1});
        assertEqual(fontFor({font_scale: 1.5}), {family: null, scale: 1.5});
        assertEqual(fontFor({font_family: '', font_scale: null}), null);
        assertEqual(paletteFor({font_family: 'Inter'}, appearance).font,
            {family: 'Inter', scale: 1});
        assertEqual(paletteFor({}, appearance).font, null);
    });

    it('applies family and scale to layouts inside withFont', () => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1);
        const cr = new Cairo.Context(surface);
        const plain = withFont(null, () => makeLayout(cr, 'Hello', 20));
        assert(plain.get_font_description().get_family().includes('Adwaita Sans'));
        const scaled = withFont({family: 'Cantarell', scale: 1.5}, () => makeLayout(cr, 'Hello', 20));
        assertEqual(scaled.get_font_description().get_family(), 'Cantarell');
        assertEqual(scaled.get_font_description().get_size(),
            Math.round(20 * 1.5 * Pango.SCALE));
        // Scoped: the previous font is restored afterwards.
        const restored = makeLayout(cr, 'Hello', 20);
        assertEqual(restored.get_font_description().get_family(),
            plain.get_font_description().get_family());
    });

    it('measures larger text with a larger scale', () => {
        const model = textModel();
        const normal = measure(model, 250);
        const larger = measure(model, 250, {family: null, scale: 1.75});
        assert(larger > normal, `${larger} should exceed ${normal}`);
        assertEqual(measure(model, 250, null), normal);
    });

    it('draws with the font carried by the palette', () => {
        const model = textModel();
        const colors = paletteFor(
            {font_family: 'Cantarell', font_scale: 1.5}, appearance);
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 400);
        const cr = new Cairo.Context(surface);
        const height = drawCard(cr, model, 250, colors);
        assertEqual(height, measure(model, 250, colors.font));
        assert(height > measure(model, 250), 'the drawn card should use the larger font');
    });

    it('zooms fixed layouts as a whole card, keeping the width', () => {
        const clock = {
            kind: 'clock', title: 'Clock', layout: 'clock', value: '09:41',
            primary: 'Monday, December 25', suffix: '', fraction: null, history: [],
        };
        assertEqual(measure(clock, 250), 128);
        assertEqual(measure(clock, 250, {family: null, scale: 1.5}), 192);
        const colors = paletteFor({font_scale: 1.5}, appearance);
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 400);
        const cr = new Cairo.Context(surface);
        // The physical width stays 250; only the height grows.
        assertEqual(drawCard(cr, clock, 250, colors), 192);
    });

    it('matches measure and draw for zoomed wrapping text', () => {
        const model = textModel(
            'Linux memory marked as cache or buffers can usually be reclaimed for applications.');
        for (const scale of [0.5, 1.25, 1.5, 2]) {
            const colors = paletteFor({font_scale: scale}, appearance);
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 800, 2000);
            const cr = new Cairo.Context(surface);
            assertEqual(drawCard(cr, model, 250, colors),
                measure(model, 250, colors.font), `scale ${scale}`);
        }
    });

    it('matches measure and draw under a global output scale', () => {
        const model = textModel(
            'Linux memory marked as cache or buffers can usually be reclaimed for applications.');
        for (const [outputScale, zoom] of [[1.5, 1.5], [2, 0.5], [0.75, 1.25]]) {
            const colors = paletteFor({font_scale: zoom}, appearance);
            const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 800, 2000);
            const cr = new Cairo.Context(surface);
            cr.scale(outputScale, outputScale);
            assertEqual(drawCard(cr, model, 250, colors),
                measure(model, 250, {...colors.font, outputScale}),
                `output ${outputScale} zoom ${zoom}`);
        }
    });

    it('scales action targets with the card', () => {
        const model = {
            layout: 'list',
            rows: [{label: 'Open', action: 'open'}],
            buttons: [{id: 'go', label: 'Go'}],
            empty: '',
        };
        const height = cardHeight(model, 250);
        const base = actionTargets(model, 250, height);
        // The card keeps its physical width, so the logical card is narrower
        // (250/1.5); its target rects are then scaled back into card pixels.
        const logical = actionTargets(model, 250 / 1.5, height);
        const scaled = actionTargetsFor(model, 250, height * 1.5, 1.5);
        assertEqual(scaled, logical.map(target => ({
            ...target,
            x: target.x * 1.5,
            y: target.y * 1.5,
            width: target.width * 1.5,
            height: target.height * 1.5,
        })));
        const first = scaled[0];
        assertEqual(actionAtFor(model, 250, height * 1.5, 1.5,
            first.x + first.width / 2, first.y + first.height / 2), first.action);
        // Unscaled calls keep the original geometry.
        assertEqual(actionTargetsFor(model, 250, height, 1), base);
        assertEqual(actionAtFor(model, 250, height, 1, 10, 10),
            actionAt(model, 250, height, 10, 10));
    });

    it('caps zoom so the logical width never drops below 140px', () => {
        assertEqual(zoomFor(250, 2), 250 / 140);
        assertEqual(zoomFor(140, 2), 1);
        assertEqual(zoomFor(250, 0.5), 0.5);
        assertEqual(250 / zoomFor(250, 2), 140);

        const clock = {
            kind: 'clock', title: 'Clock', layout: 'clock', value: '09:41',
            primary: 'Monday, December 25', suffix: '', fraction: null, history: [],
        };
        const capped = measure(clock, 250, {family: null, scale: 2});
        assertEqual(capped, measure(clock, 250, {family: null, scale: 250 / 140}));
        const colors = paletteFor({font_scale: 2}, appearance);
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 320, 400);
        const cr = new Cairo.Context(surface);
        assertEqual(drawCard(cr, clock, 250, colors), capped);

        // A card already at the 140px minimum does not zoom at all.
        assertEqual(measure(clock, 140, {family: null, scale: 2}), measure(clock, 140));
        const smallColors = paletteFor({font_scale: 2}, appearance);
        const smallSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 200, 400);
        const smallCr = new Cairo.Context(smallSurface);
        assertEqual(drawCard(smallCr, clock, 140, smallColors), measure(clock, 140));
    });

    it('uses the capped zoom for action targets', () => {
        const model = {
            layout: 'list',
            rows: [{label: 'Open', action: 'open'}],
            buttons: [{id: 'go', label: 'Go'}],
            empty: '',
        };
        const zoom = zoomFor(250, 2);
        const height = cardHeight(model, 250) * zoom;
        const logical = actionTargets(model, 250 / zoom, height / zoom);
        const scaled = actionTargetsFor(model, 250, height, 2);
        assertEqual(scaled, logical.map(target => ({
            ...target,
            x: target.x * zoom,
            y: target.y * zoom,
            width: target.width * zoom,
            height: target.height * zoom,
        })));
        const first = scaled[0];
        assertEqual(actionAtFor(model, 250, height, 2,
            first.x + first.width / 2, first.y + first.height / 2), first.action);
        // At the 140px minimum the cap makes the zoom 1: no scaling at all.
        const minHeight = cardHeight(model, 140);
        assertEqual(actionTargetsFor(model, 140, minHeight, 2),
            actionTargets(model, 140, minHeight));
    });

    it('caps only zoom above 100% and keeps the logical width at 140px or more', () => {
        for (const width of [140, 180, 250, 340, 640]) {
            for (const scale of [0.5, 0.75, 1])
                assertEqual(zoomFor(width, scale), scale, `width ${width} scale ${scale}`);
            for (const scale of [1.25, 1.5, 2]) {
                const zoom = zoomFor(width, scale);
                assertEqual(zoom, Math.min(scale, width / 140), `width ${width} scale ${scale}`);
                assert(width / zoom >= 140 - 1e-9,
                    `logical width ${width / zoom} at width ${width} scale ${scale}`);
            }
        }
    });

    it('matches measure and draw for fixed and text layouts at multiple sizes', () => {
        const clock = {
            kind: 'clock', title: 'Clock', layout: 'clock', value: '09:41',
            primary: 'Monday, December 25', suffix: '', fraction: null, history: [],
        };
        const note = textModel(
            'Linux memory marked as cache or buffers can usually be reclaimed for applications.');
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 800, 2400);
        const cr = new Cairo.Context(surface);
        for (const [name, model] of [['clock', clock], ['text', note]]) {
            for (const width of [140, 180, 250, 340]) {
                for (const scale of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
                    const colors = paletteFor({font_scale: scale}, appearance);
                    const measured = measure(model, width, colors.font);
                    assert(Number.isFinite(measured) && measured > 0,
                        `${name} width ${width} scale ${scale} measured ${measured}`);
                    assertEqual(drawCard(cr, model, width, colors), measured,
                        `${name} width ${width} scale ${scale}`);
                }
            }
        }
    });

    it('does not leak font state between measured and drawn cards', () => {
        const plain = textModel('A plain note that wraps consistently across measurements.');
        const styled = textModel('A styled note with a different family and scale.');
        const font = {family: 'Cantarell', scale: 1.5};
        const baseline = measure(plain, 250);
        const styledHeight = measure(styled, 250, font);
        assertEqual(measure(plain, 250), baseline, 'measure after a styled measure');

        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 800, 2400);
        const cr = new Cairo.Context(surface);
        const styledColors = paletteFor(
            {font_family: 'Cantarell', font_scale: 1.5}, appearance);
        assertEqual(drawCard(cr, styled, 250, styledColors), styledHeight);
        assertEqual(measure(plain, 250), baseline, 'measure after a styled draw');

        const plainColors = paletteFor({}, appearance);
        assertEqual(drawCard(cr, plain, 250, plainColors), baseline);
        assertEqual(measure(plain, 250), baseline, 'measure after a plain draw');

        // Nested scopes restore the outer font, then the default.
        withFont(font, () => {
            const outer = makeLayout(cr, 'Hello', 20).get_font_description();
            assertEqual(outer.get_family(), 'Cantarell');
            assertEqual(outer.get_size(), Math.round(20 * 1.5 * Pango.SCALE));
            withFont(null, () => {
                const inner = makeLayout(cr, 'Hello', 20).get_font_description();
                assert(inner.get_family().includes('Adwaita Sans'));
            });
            const restored = makeLayout(cr, 'Hello', 20).get_font_description();
            assertEqual(restored.get_family(), 'Cantarell');
            assertEqual(restored.get_size(), Math.round(20 * 1.5 * Pango.SCALE));
        });
        const after = makeLayout(cr, 'Hello', 20).get_font_description();
        assert(after.get_family().includes('Adwaita Sans'));
    });

    it('restores the previous font when a scoped call throws', () => {
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 1, 1);
        const cr = new Cairo.Context(surface);
        const baseline = makeLayout(cr, 'Hello', 20).get_font_description().get_family();
        let caught = null;
        try {
            withFont({family: 'Cantarell', scale: 1.5}, () => {
                throw new Error('boom');
            });
        } catch (error) {
            caught = error;
        }
        assert(caught && /boom/.test(String(caught)), 'withFont should propagate the error');
        assertEqual(makeLayout(cr, 'Hello', 20).get_font_description().get_family(), baseline);
    });

    it('keeps action targets inside the card at capped zoom', () => {
        const model = {
            layout: 'list',
            rows: [
                {label: 'Open', action: 'open'},
                {label: 'Other', detail: 'detail', action: 'other'},
            ],
            buttons: [{id: 'go', label: 'Go'}, {id: 'stop', label: 'Stop'}],
            empty: '',
        };
        for (const width of [140, 180, 250, 340]) {
            for (const scale of [0.5, 0.75, 1.25, 1.5, 2]) {
                const zoom = zoomFor(width, scale);
                const height = cardHeight(model, width / zoom) * zoom;
                const targets = actionTargetsFor(model, width, height, scale);
                assert(targets.length >= 3, `width ${width} scale ${scale} targets`);
                for (const target of targets) {
                    const label = `width ${width} scale ${scale} ${JSON.stringify(target)}`;
                    assert(target.x >= -1e-9 && target.y >= -1e-9, label);
                    assert(target.x + target.width <= width + 1e-9, label);
                    assert(target.y + target.height <= height + 1e-9, label);
                    assertEqual(actionAtFor(model, width, height, scale,
                        target.x + target.width / 2, target.y + target.height / 2),
                    target.action, `hit ${label}`);
                }
            }
        }
    });
});