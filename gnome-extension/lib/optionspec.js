// The widget catalog and the per-type option rows, as data. The prefs forms
// are built from this table (and, in 0b-2, the command line's help). Labels
// and choices follow the Python editor (widgetry/window.py).
//
// Row kinds: switch, choice (choices: [[value, label]]), int (min, max),
// text, path (absolute), host (validated like config.js), zones (cities or
// IANA names) and place (a city with coordinates: keys lists every option it
// sets). hidden rows are options the editor does not show.

export const WIDGET_TYPES = {
    clock: ['Clock', 'Time and date, with optional seconds', 'preferences-system-time-symbolic'],
    cpu: ['CPU', 'Processor usage and load average', 'org.gnome.SystemMonitor-symbolic'],
    memory: ['Memory', 'RAM use and available memory', 'media-flash-symbolic'],
    disk: ['Disk', 'Free and used space for a folder or mount', 'drive-harddisk-symbolic'],
    network: ['Network', 'Current download and upload rates', 'network-transmit-receive-symbolic'],
    battery: ['Battery', 'Charge level and charging state', 'battery-good-symbolic'],
    temperature: ['Temperature', 'A reading from the system thermal sensors', 'power-profile-performance-symbolic'],
    uptime: ['Uptime', 'How long this Fedora session has been running', 'alarm-symbolic'],
    system: ['System', 'Fedora release, host name, and kernel', 'computer-symbolic'],
    note: ['Note', 'A short note kept on your desktop', 'document-edit-symbolic'],
    fact: ['Daily Discovery', 'A small Linux or Fedora fact that changes daily', 'starred-symbolic'],
    weather: ['Weather', 'Current conditions and a three-day forecast', 'weather-few-clouds-symbolic'],
    wind: ['Wind', 'Current wind and an hourly forecast', 'weather-windy-symbolic'],
    template: ['Template', 'Conky-style text with live values', 'text-x-generic-symbolic'],
    command: ['Command', 'Output from an approved command', 'utilities-terminal-symbolic'],
    netperf: ['Network Performance', 'Latency, jitter, and packet loss to your router or a host',
        'network-wireless-signal-excellent-symbolic'],
    now_playing: ['Now Playing', 'The song or video playing in any media app', 'audio-x-generic-symbolic'],
    calendar: ['Calendar', 'This month and your upcoming events', 'x-office-calendar-symbolic'],
    processes: ['Top Processes', 'The apps using the most CPU or memory', 'view-list-symbolic'],
    gpu: ['GPU', 'Graphics load, memory, and temperature', 'video-display-symbolic'],
    world_clock: ['World Clock', 'The time in other cities', 'find-location-symbolic'],
    cores: ['CPU Cores', 'Load on every processor core', 'view-app-grid-symbolic'],
    disk_io: ['Disk Activity', 'How fast your drives are reading and writing', 'drive-multidisk-symbolic'],
    sky: ['Sun & Moon', 'Sunrise, sunset, daylight, and the moon phase', 'daytime-sunset-symbolic'],
    devices: ['Device Batteries', 'Battery levels of your mouse, keyboard, and headphones', 'input-mouse-symbolic'],
    updates: ['Updates', 'Pending system and Flatpak updates (no downloads)', 'software-update-available-symbolic'],
};

const TIME_FORMATS = [['auto', 'Automatic'], ['12-hour', '12-hour'], ['24-hour', '24-hour']];
const usageBar = {key: 'show_bar', kind: 'switch', label: 'Show usage bar'};
const place = {
    key: 'location', keys: ['location', 'latitude', 'longitude'], kind: 'place', label: 'City',
};

export const OPTION_SPEC = {
    clock: {rows: [
        {key: 'show_date', kind: 'switch', label: 'Show date'},
        {key: 'show_seconds', kind: 'switch', label: 'Show seconds'},
        {key: 'time_format', kind: 'choice', label: 'Time format', choices: TIME_FORMATS},
    ]},
    cpu: {rows: [usageBar]},
    memory: {rows: [usageBar]},
    disk: {rows: [
        {key: 'path', kind: 'path', label: 'Folder or mount point',
            invalid: 'Enter an absolute path, such as /home'},
        usageBar,
    ]},
    network: {rows: [{...usageBar, hidden: true}]},
    battery: {rows: [usageBar]},
    temperature: {rows: [usageBar]},
    uptime: {rows: []},
    system: {rows: [
        {key: 'show_os', kind: 'switch', label: 'Show Fedora release'},
        {key: 'show_host', kind: 'switch', label: 'Show host name'},
    ]},
    note: {rows: [
        {key: 'text', kind: 'text', label: 'Note text'},
        {key: 'align', kind: 'choice', label: 'Alignment',
            choices: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']]},
    ]},
    template: {rows: [
        {key: 'template', kind: 'multiline', label: 'Template'},
        {key: 'align', kind: 'choice', label: 'Alignment',
            choices: [['left', 'Left'], ['center', 'Center'], ['right', 'Right']]},
    ]},
    fact: {rows: [
        {key: 'category', kind: 'choice', label: 'Topics',
            choices: [['mixed', 'Fedora and Linux'], ['fedora', 'Fedora'], ['linux', 'Linux']]},
    ]},
    weather: {
        description: 'Weather comes from Open-Meteo. Only the coordinates of the city you choose are sent; ' +
            'no account or key is needed.',
        rows: [
            place,
            {key: 'units', kind: 'choice', label: 'Units',
                choices: [['auto', 'Automatic'], ['celsius', 'Celsius'], ['fahrenheit', 'Fahrenheit']]},
            {key: 'show_forecast', kind: 'switch', label: 'Three-day forecast'},
        ],
    },
    wind: {
        description: 'Wind comes from Open-Meteo. Only the coordinates of the city you choose are sent; ' +
            'no account or key is needed.',
        rows: [
            place,
            {key: 'units', kind: 'choice', label: 'Units',
                choices: [['auto', 'Automatic'], ['celsius', 'km/h'], ['fahrenheit', 'mph']]},
            {key: 'show_hourly', kind: 'switch', label: 'Hourly forecast'},
            {key: 'hours', kind: 'int', label: 'Hours to show', min: 3, max: 12},
        ],
    },
    sky: {
        description: 'Sunrise, sunset, and the moon are calculated on this computer. ' +
            'Only the city search contacts Open-Meteo.',
        rows: [place, {key: 'show_moon', kind: 'switch', label: 'Moon phase'}],
    },
    netperf: {
        description: "Pings once per refresh. The router stays on your network; Internet pings Cloudflare's 1.1.1.1.",
        rows: [
            {key: 'target', kind: 'choice', label: 'Measure to',
                choices: [['gateway', 'Your router'], ['internet', 'Internet (1.1.1.1)'],
                    ['custom', 'A host you choose']]},
            {key: 'host', kind: 'host', label: 'Host name or IP address',
                invalid: 'Enter a host name or IP address'},
            {key: 'show_graph', kind: 'switch', label: 'Latency graph'},
        ],
    },
    now_playing: {
        description: 'Works with any app that supports MPRIS media controls.',
        rows: [{key: 'show_art', kind: 'switch', label: 'Album art'}],
    },
    calendar: {
        description: "Shows the calendars you added in Settings → Online Accounts, as listed in GNOME's own " +
            'calendar menu.',
        rows: [
            {key: 'show_month', kind: 'switch', label: 'Month view'},
            {key: 'days', kind: 'int', label: 'Days ahead', min: 1, max: 31},
            {key: 'max_events', kind: 'int', label: 'Events to show', min: 1, max: 8},
        ],
    },
    processes: {rows: [
        {key: 'sort', kind: 'choice', label: 'Sort by', choices: [['cpu', 'CPU'], ['memory', 'Memory']]},
        {key: 'count', kind: 'int', label: 'Processes to show', min: 1, max: 10},
        {key: 'group', kind: 'switch', label: 'Group by app'},
    ]},
    gpu: {rows: [{...usageBar, hidden: true}]},
    world_clock: {rows: [
        {key: 'zones', kind: 'zones', label: 'Cities or time zones, separated by commas',
            invalid: 'Unknown city or time zone'},
        {key: 'time_format', kind: 'choice', label: 'Time format', choices: TIME_FORMATS},
    ]},
    cores: {rows: []},
    disk_io: {rows: [{key: 'show_graph', kind: 'switch', label: 'Activity graph'}]},
    devices: {
        description: 'Wireless mice, keyboards, headphones, and controllers.',
        rows: [{key: 'include_system', kind: 'switch', label: "Include this computer's battery"}],
    },
    updates: {
        description: 'Reads the package lists dnf, apt, or pacman already keep. ' +
            'It never downloads anything or installs updates.',
        rows: [
            {key: 'system', kind: 'switch', label: 'System packages'},
            {key: 'flatpak', kind: 'switch', label: 'Flatpak apps'},
        ],
    },
    command: {
        description: 'Runs only after you approve the exact argument list. No shell is used.',
        rows: [
            {key: 'argv', kind: 'argv', label: 'Command (one argument per line)'},
            {key: 'timeout', kind: 'int', label: 'Time limit (seconds)', min: 1, max: 30},
            {key: 'parse', kind: 'choice', label: 'Output',
                choices: [['text', 'Text'], ['number', 'Number'], ['lines', 'Lines']]},
            {key: 'max_lines', kind: 'int', label: 'Lines to show', min: 1, max: 12},
            {key: 'unit', kind: 'text', label: 'Unit suffix'},
            {key: 'approval', kind: 'approval', label: 'Approval'},
        ],
    },
};

// Every option key a row sets. Non-option rows (like the approval button)
// contribute none.
export function rowKeys(row) {
    if (row.kind === 'approval')
        return [];
    return row.keys ?? [row.key];
}
