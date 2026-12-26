// Runs lib/plugins.js over cases from tests/test_plugins.py and prints the results.
import * as plugins from '../gnome-extension/lib/plugins.js';

const {manifests, templates, models, urls, indexes} = JSON.parse(ARGV[0]);
const attempt = fn => {
    try {
        return {ok: fn()};
    } catch (error) {
        if (!(error instanceof plugins.PluginError))
            throw error;
        return {error: error.message};
    }
};
const snake = model => {
    const result = {...model};
    if ('headlineDetail' in result) {
        result.headline_detail = result.headlineDetail;
        delete result.headlineDetail;
    }
    return result;
};
print(JSON.stringify({
    manifests: manifests.map(raw => attempt(() => plugins.validateManifest(raw))),
    templates: templates.map(([template, context]) => attempt(() => plugins.render(template, context))),
    models: models.map(([raw, data, settings]) => snake(plugins.pluginModel(plugins.validateManifest(raw), data, settings))),
    urls: urls.map(([raw, settings]) => attempt(() => {
        const manifest = plugins.validateManifest(raw);
        return plugins.sourceUrl(manifest, plugins.effectiveSettings(manifest, settings));
    })),
    indexes: (indexes ?? []).map(text => attempt(() => plugins.parseIndex(text))),
}));
