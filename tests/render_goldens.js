// Render the golden view models with the Shell renderer for the visual diff.
//   gjs -m tests/render_goldens.js tests/fixtures/model_inputs.json dist/visual-diff
//
// Builds the same models as tests/golden_models.js (its mapping helpers are
// imported, not copied), then draws every case in dark and light themes onto
// a transparent ARGB32 surface with the card at (40,40). Font cases reuse a
// base case's model and add the per-widget font fields so the diff covers
// lib/render.js's font path. tests/test_visual_diff.py renders the matching
// Python models and compares pixels.

import Cairo from 'cairo';
import GLib from 'gi://GLib';

import {drawCard, measure, paletteFor} from '../gnome-extension/lib/render.js';

// Reuse golden_models.js without running its CLI. The flag is read by that
// module at import time; the dynamic import keeps this file's static imports
// (and the flag assignment) ordered correctly.
globalThis.__WIDGETRY_GOLDEN_LIB = true;
const {buildRawModel, loadCases} = await import('./golden_models.js');

const MARGIN = 40;
const THEMES = ['dark', 'light'];

// Extra render-only cases: font is not part of the display contract, so the
// golden models stay unchanged. Each entry names a base fixture case and the
// font override to apply. Ids must be filename-safe and unique.
export const FONT_CASES = [
    {id: 'clock-24h-date--font-cantarell', base: 'clock-24h-date',
     font_family: 'Cantarell', font_scale: null},
    {id: 'clock-24h-date--font-cantarell-150', base: 'clock-24h-date',
     font_family: 'Cantarell', font_scale: 1.5},
    {id: 'cpu-data--font-scale-150', base: 'cpu-data',
     font_family: null, font_scale: 1.5},
    {id: 'cpu-data--font-cantarell-125', base: 'cpu-data',
     font_family: 'Cantarell', font_scale: 1.25},
    {id: 'memory-data--font-liberation-serif-150', base: 'memory-data',
     font_family: 'Liberation Serif', font_scale: 1.5},
    {id: 'note-text--font-liberation-serif-125', base: 'note-text',
     font_family: 'Liberation Serif', font_scale: 1.25},
    {id: 'template-time--font-source-code-pro-075', base: 'template-time',
     font_family: 'Source Code Pro', font_scale: 0.75},
];

const [inputPath, outRoot] = ARGV;
if (!inputPath || !outRoot) {
    printerr('usage: gjs -m tests/render_goldens.js <model_inputs.json> <out-dir>');
    imports.system.exit(2);
}

const cases = loadCases(inputPath);
const byId = new Map(cases.map(item => [item.id, item]));
const models = new Map();
for (const item of cases) {
    const model = buildRawModel(item);
    // Hermetic art: never pass an art surface, so cards draw their
    // placeholders (tests/render_goldens.py stubs Python's _load_art).
    if (model.artSurface !== undefined && model.artSurface !== null)
        throw new Error(`${item.id}: unexpected art surface`);
    delete model.artSurface;
    models.set(item.id, model);
}

const renders = [];
for (const item of cases)
    renders.push({id: item.id, base: item.id, font_family: null, font_scale: null});
for (const fontCase of FONT_CASES) {
    if (!byId.has(fontCase.base))
        throw new Error(`font case ${fontCase.id}: unknown base ${fontCase.base}`);
    renders.push({...fontCase});
}

GLib.mkdir_with_parents(outRoot, 0o755);
const manifest = {
    generator: 'tests/render_goldens.js',
    margin: MARGIN,
    themes: THEMES,
    font_cases: FONT_CASES,
    renders: [],
};

for (const theme of THEMES) {
    const themeDir = GLib.build_filenamev([outRoot, theme]);
    GLib.mkdir_with_parents(themeDir, 0o755);
    for (const render of renders) {
        const base = byId.get(render.base);
        const model = models.get(render.base);
        const widget = {
            id: 'golden', type: base.type, title: base.title, width: base.width,
            options: {...base.options},
            font_family: render.font_family,
            font_scale: render.font_scale,
        };
        const colors = paletteFor(widget, {theme, accent: 'blue', opacity: 0.9});
        const height = measure(model, base.width, colors.font);
        const widthPx = Math.ceil(base.width + MARGIN * 2);
        const heightPx = Math.ceil(height + MARGIN * 2);
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, widthPx, heightPx);
        const cr = new Cairo.Context(surface);
        cr.translate(MARGIN, MARGIN);
        const drawn = drawCard(cr, model, base.width, colors);
        if (Math.abs(drawn - height) > 0.01)
            throw new Error(`${render.id}/${theme}: measure ${height} != draw ${drawn}`);
        cr.$dispose();
        const file = `${theme}/${render.id}.png`;
        const status = surface.writeToPNG(GLib.build_filenamev([outRoot, file]));
        // GJS returns undefined on success (and throws on failure).
        if (status !== undefined && status !== 0)
            throw new Error(`${file}: PNG write failed (${status})`);
        surface.finish();
        manifest.renders.push({
            id: render.id,
            base: render.base,
            theme,
            file,
            width: widthPx,
            height: heightPx,
            card_height: height,
            font_family: render.font_family,
            font_scale: render.font_scale,
        });
    }
}

const manifestPath = GLib.build_filenamev([outRoot, 'manifest.json']);
GLib.file_set_contents(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
print(`RENDER_GOLDENS_OK ${manifest.renders.length} renders -> ${outRoot}`);