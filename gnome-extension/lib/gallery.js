// The widget gallery: categories, search and suggestions, ported from the
// retired Python editor. tests/js/gallery.test.js checks it against the
// frozen tests/fixtures/gallery_expected.json. suggest() is pure; the prefs
// window gathers the signals.

import {WIDGET_TYPES} from './optionspec.js';

export const CATEGORIES = [
    ['time', 'Time & Planning', ['clock', 'world_clock', 'calendar', 'next_meeting', 'tasks', 'pomodoro']],
    ['system', 'System', ['cpu', 'cores', 'memory', 'disk', 'disk_io', 'network', 'netperf', 'battery', 'devices', 'temperature', 'gpu', 'processes', 'uptime', 'system', 'updates', 'backup']],
    ['outdoors', 'Weather & Sky', ['weather', 'wind', 'air_quality', 'radar', 'sky', 'stargazing', 'iss']],
    ['online', 'News & Accounts', ['rss', 'stocks', 'sports', 'transit', 'github', 'email', 'packages']],
    ['home', 'Home & Servers', ['server_status', 'home_assistant', 'pihole', 'syncthing']],
    ['desk', 'On Your Desk', ['note', 'fact', 'now_playing', 'photo', 'clipboard', 'template', 'command', 'plugin']],
];

// Extra words people search for.
export const KEYWORDS = {
    clock: 'time date',
    world_clock: 'timezone time zone cities',
    calendar: 'events agenda month',
    next_meeting: 'event countdown agenda',
    tasks: 'todo to-do list',
    pomodoro: 'timer focus break productivity',
    cpu: 'processor load',
    memory: 'ram swap',
    cores: 'threads per-core processor',
    disk_io: 'read write ssd throughput',
    processes: 'apps top task manager',
    uptime: 'boot running session',
    system: 'kernel hostname release os',
    disk: 'storage space drive',
    network: 'bandwidth download upload internet',
    netperf: 'ping latency internet wifi',
    battery: 'power charge laptop',
    devices: 'mouse keyboard headphones bluetooth',
    temperature: 'heat sensors thermal',
    gpu: 'graphics nvidia amd video',
    updates: 'dnf apt pacman flatpak software',
    backup: 'deja dup restore',
    weather: 'forecast rain temperature',
    wind: 'gusts breeze forecast',
    air_quality: 'aqi pollution pollen',
    radar: 'rain snow storm precipitation map',
    sky: 'sunrise sunset moon',
    stargazing: 'astronomy telescope night',
    iss: 'space station aurora northern lights',
    rss: 'news headlines atom feed',
    stocks: 'ticker shares market finance',
    sports: 'nfl nba mlb nhl soccer football scores',
    transit: 'bus train subway departures',
    github: 'pull requests issues notifications code',
    email: 'imap mail inbox unread',
    packages: 'parcel shipping delivery tracking',
    server_status: 'uptime monitor website http',
    home_assistant: 'smart home sensors lights',
    pihole: 'ads dns blocker',
    syncthing: 'sync files devices',
    note: 'sticky memo text',
    fact: 'trivia tip',
    now_playing: 'music media spotify mpris song',
    photo: 'pictures slideshow images',
    clipboard: 'copy paste',
    template: 'conky text',
    command: 'script shell output',
    plugin: 'community plugin custom json extension addon',
};

export const MAX_SUGGESTIONS = 4;

export function categoryOf(type) {
    return CATEGORIES.find(([, , types]) => types.includes(type))?.[0] ?? 'desk';
}

const words = text => text.toLowerCase().split(/[^0-9a-z]+/).filter(Boolean);

// Every word of the query starts a word of the type's name, description,
// category or keywords.
export function matches(type, query) {
    const needles = words(query);
    if (!needles.length)
        return true;
    const [name, description] = WIDGET_TYPES[type];
    const label = CATEGORIES.find(([id]) => id === categoryOf(type))[1];
    const haystack = words([name, description, label, KEYWORDS[type] ?? '', type].join(' '));
    return needles.every(needle => haystack.some(word => word.startsWith(needle)));
}

// Matching types, in gallery order.
export function search(query) {
    return CATEGORIES.flatMap(([, , types]) => types).filter(type => matches(type, query));
}

// Each rule: [type, signal, reason], tried in order.
export const RULES = [
    ['calendar', 'calendar_app', 'You have a calendar app'],
    ['next_meeting', 'calendar_app', 'You have a calendar app'],
    ['battery', 'battery', 'This computer has a battery'],
    ['now_playing', 'media_app', 'You have a music or video app'],
    ['syncthing', 'syncthing', 'Syncthing runs on this computer'],
    ['backup', 'deja_dup', 'Déjà Dup backs up this computer'],
    ['gpu', 'nvidia', 'An NVIDIA graphics card is installed'],
    ['devices', 'bluetooth', 'You use Bluetooth devices'],
    ['tasks', 'todo_txt', 'You keep a todo.txt file'],
    ['photo', 'pictures', 'Your Pictures folder has photos'],
    ['weather', 'always', 'Popular'],
    ['clock', 'always', 'Popular'],
    ['cpu', 'always', 'Popular'],
];

// Up to MAX_SUGGESTIONS [type, reason] pairs not already on the desktop.
export function suggest(signals, existing) {
    const have = new Set([...signals, 'always']);
    const taken = new Set(existing);
    const result = [];
    for (const [type, signal, reason] of RULES) {
        if (have.has(signal) && !taken.has(type)) {
            result.push([type, reason]);
            taken.add(type);
        }
        if (result.length >= MAX_SUGGESTIONS)
            break;
    }
    return result;
}

export const CALENDAR_APPS = ['org.gnome.Calendar', 'org.gnome.Evolution', 'org.kde.merkuro.calendar', 'org.mozilla.Thunderbird', 'thunderbird'];
export const MEDIA_APPS = ['com.spotify.Client', 'spotify', 'org.gnome.Rhythmbox3', 'rhythmbox', 'org.gnome.Music', 'io.bassi.Amberol', 'org.videolan.VLC', 'vlc', 'org.gnome.Totem', 'org.gnome.Showtime', 'io.github.celluloid_player.Celluloid', 'org.strawberrymusicplayer.strawberry', 'org.gnome.Lollypop', 'de.haeckerfelix.Shortwave', 'com.github.neithern.g4music'];
export const PHOTO_SUFFIXES = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.avif'];

// Signals from installed apps (desktop ids) and facts about this computer.
export function signalsFrom(appIds, facts = {}) {
    const apps = new Set([...appIds].map(id => id.replace(/\.desktop$/, '')));
    const found = new Set();
    if (CALENDAR_APPS.some(id => apps.has(id)))
        found.add('calendar_app');
    if (MEDIA_APPS.some(id => apps.has(id)))
        found.add('media_app');
    if (apps.has('org.gnome.DejaDup') || apps.has('deja-dup'))
        found.add('deja_dup');
    if (apps.has('syncthing-start') || apps.has('syncthing-ui') || facts.syncthing)
        found.add('syncthing');
    for (const name of ['battery', 'nvidia', 'bluetooth', 'todo_txt', 'pictures']) {
        if (facts[name])
            found.add(name);
    }
    return found;
}
