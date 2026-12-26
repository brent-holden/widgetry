// The widget catalog and the per-type option rows, as data. The prefs forms
// are built from this table (and, in 0b-2, the command line's help). Labels
// and choices follow the Python editor (widgetry/window.py).
//
// Row kinds: switch, choice (choices: [[value, label]]), int (min, max),
// text (optionally checked against config.js TEXT_PATTERNS), list (one
// item per line, checked against LIST_OPTIONS), path (absolute), host
// (validated like config.js), zones (cities or IANA names) and place (a city
// with coordinates: keys lists every option it sets), server (a host name
// for a network service), file (empty or an absolute path) and secret (kept
// by credentials.js, never in config.json; tied to `bound` or to the `bind`
// option values joined with "|"). hidden rows are options
// the editor does not show. widgetry/optionspec.py mirrors the rows of the
// newer types for the Python editor.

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
    stocks: ['Stocks', "Prices and the day's change for ticker symbols", 'x-office-spreadsheet-symbolic'],
    rss: ['News Feeds', 'The newest headlines from RSS and Atom feeds', 'application-rss+xml-symbolic'],
    server_status: ['Server Status', 'Whether your websites and services respond, and how fast',
        'network-server-symbolic'],
    air_quality: ['Air Quality', 'Air quality index, particles, ozone, and pollen', 'weather-fog-symbolic'],
    sports: ['Sports Scores', 'Live and recent scores for your league and teams', 'applications-games-symbolic'],
    iss: ['ISS & Aurora', 'Where the space station is, and your chance of aurora', 'airplane-mode-symbolic'],
    stargazing: ['Stargazing', "Tonight's clouds, moonlight, and hours of darkness", 'night-light-symbolic'],
    transit: ['Transit Departures', 'The next departures from a stop or station', 'mark-location-symbolic'],
    next_meeting: ['Next Meeting', 'A countdown to your next calendar event', 'appointment-soon-symbolic'],
    github: ['GitHub', 'Unread GitHub notifications: reviews, mentions, and issues', 'preferences-system-notifications-symbolic'],
    home_assistant: ['Home Assistant', 'Sensors and switches from your Home Assistant', 'go-home-symbolic'],
    pihole: ['Pi-hole', "Ad blocking status and today's blocked queries", 'security-high-symbolic'],
    syncthing: ['Syncthing', 'Folder sync progress and connected devices', 'view-refresh-symbolic'],
    email: ['Email', 'Unread messages in an IMAP mailbox', 'mail-unread-symbolic'],
    packages: ['Package Tracker', 'Where your parcels are and when they arrive', 'package-x-generic-symbolic'],
    tasks: ['Tasks', 'Open tasks from a todo.txt file, soonest due first', 'checkbox-checked-symbolic'],
    backup: ['Backup Status', "When your last backup ran, with a warning when it's overdue", 'drive-harddisk-symbolic'],
    pomodoro: ['Focus Timer', 'A Pomodoro timer: focus sessions with short and long breaks', 'emoji-food-symbolic'],
    clipboard: ['Clipboard History', 'Recently copied text; click an entry to copy it again', 'edit-paste-symbolic'],
    photo: ['Photo Frame', 'Pictures from a folder, changing on a schedule', 'image-x-generic-symbolic'],
    plugin: ['Community Widget', 'A widget from an installed plugin: news, prices, your own data', 'application-x-addon-symbolic'],
    radar: ['Rain Radar', 'Live rain and snow radar around your city', 'weather-showers-scattered-symbolic'],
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
    network: {rows: [
        {...usageBar, hidden: true},
        {key: 'interfaces', kind: 'list', label: 'Interfaces, one per line (empty = automatic)'},
    ]},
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
            'no account or key is needed. Click the card to open a live wind map.',
        rows: [
            place,
            {key: 'units', kind: 'choice', label: 'Units',
                choices: [['auto', 'Automatic'], ['celsius', 'km/h'], ['fahrenheit', 'mph']]},
            {key: 'show_peak', kind: 'switch', label: 'Peak wind in the next 24 hours'},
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
    stocks: {
        description: 'Quotes come from Yahoo Finance and may be delayed. Only the symbols are sent.',
        rows: [{key: 'symbols', kind: 'list', label: 'Ticker symbols, one per line'}],
    },
    rss: {
        description: 'Each feed is fetched directly from its site.',
        rows: [
            {key: 'feeds', kind: 'list', label: 'Feed addresses, one per line'},
            {key: 'count', kind: 'int', label: 'Headlines to show', min: 1, max: 10},
        ],
    },
    server_status: {
        description: 'Each address is requested once per refresh. Any reply below HTTP 400 counts as up.',
        rows: [{key: 'urls', kind: 'list', label: 'Addresses, one per line'}],
    },
    air_quality: {
        description: 'Air quality comes from Open-Meteo. Pollen is reported in Europe only. ' +
            'Only the coordinates of the city you choose are sent.',
        rows: [
            place,
            {key: 'index', kind: 'choice', label: 'Index', choices: [['us', 'US AQI'], ['european', 'European AQI']]},
            {key: 'show_pollen', kind: 'switch', label: 'Pollen'},
        ],
    },
    sports: {
        description: "Scores come from ESPN's public scoreboard.",
        rows: [
            {key: 'league', kind: 'choice', label: 'League', choices: [
                ['nfl', 'NFL'], ['ncaaf', 'College football'], ['nba', 'NBA'], ['wnba', 'WNBA'],
                ['ncaab', 'College basketball'], ['mlb', 'MLB'], ['nhl', 'NHL'], ['mls', 'MLS'],
                ['epl', 'Premier League']]},
            {key: 'teams', kind: 'list', label: 'Teams to follow (abbreviations), one per line'},
            {key: 'count', kind: 'int', label: 'Games to show', min: 1, max: 10},
        ],
    },
    iss: {
        description: "The station's position comes from wheretheiss.at and the Kp index from NOAA. " +
            'Your city stays on this computer.',
        rows: [place],
    },
    stargazing: {
        description: 'Cloud cover comes from Open-Meteo; darkness and moonlight are calculated on this computer.',
        rows: [place],
    },
    transit: {
        description: 'MBTA and TfL use their own public data; Transitous is a free community service ' +
            'covering many countries. Stop IDs look like place-pktrm (MBTA), 940GZZLUOXC (TfL), or ' +
            'de-DELFI_de:11000:900003201_G (Transitous).',
        rows: [
            {key: 'provider', kind: 'choice', label: 'Operator',
                choices: [['mbta', 'MBTA (Boston)'], ['tfl', 'TfL (London)'], ['transitous', 'Transitous (worldwide)']]},
            {key: 'stop', kind: 'text', label: 'Stop ID', invalid: 'Enter a stop ID such as place-pktrm'},
            {key: 'count', kind: 'int', label: 'Departures to show', min: 1, max: 10},
        ],
    },
    next_meeting: {
        description: "Uses the calendars in GNOME's calendar menu. All-day events are skipped.",
        rows: [{key: 'lookahead', kind: 'int', label: 'Look ahead (hours)', min: 1, max: 48}],
    },
    github: {
        description: 'Needs a classic personal access token with the notifications scope (github.com/settings/tokens). The token is kept in ~/.local/state/widgetry, never in the configuration file, and is only sent to api.github.com.',
        rows: [
            {key: 'token', keys: [], kind: 'secret', label: 'Access token', bound: 'https://api.github.com'},
            {key: 'count', kind: 'int', label: 'Notifications to show', min: 1, max: 10},
            {key: 'participating', kind: 'switch', label: 'Only threads I take part in'},
        ],
    },
    home_assistant: {
        description: 'Create a long-lived access token on your Home Assistant profile page. The token is only sent to the address it was entered for.',
        rows: [
            {key: 'url', kind: 'text', label: 'Address', invalid: 'Enter an address such as http://homeassistant.local:8123'},
            {key: 'token', keys: [], kind: 'secret', label: 'Long-lived access token', bind: ['url']},
            {key: 'entities', kind: 'list', label: 'Entity IDs, one per line (such as sensor.outside_temperature)'},
        ],
    },
    pihole: {
        description: 'For Pi-hole 6. Use an app password from Settings → Web interface / API, or leave it empty if your Pi-hole has no password.',
        rows: [
            {key: 'url', kind: 'text', label: 'Address', invalid: 'Enter an address such as http://pi.hole'},
            {key: 'password', keys: [], kind: 'secret', label: 'App password', bind: ['url']},
        ],
    },
    syncthing: {
        description: "On this computer the API key is read from Syncthing's own settings. For another device, copy the key from its Settings → General page.",
        rows: [
            {key: 'url', kind: 'text', label: 'Address', invalid: 'Enter an address such as http://127.0.0.1:8384'},
            {key: 'api_key', keys: [], kind: 'secret', label: 'API key (optional on this computer)', bind: ['url']},
        ],
    },
    email: {
        description: 'Counts unread messages over IMAP with TLS; messages are never downloaded. The password is kept in ~/.local/state/widgetry and only sent to this server. Gmail and Outlook need an app password.',
        rows: [
            {key: 'host', kind: 'server', label: 'IMAP server', invalid: 'Enter a server name such as imap.example.com'},
            {key: 'port', kind: 'int', label: 'Port', min: 1, max: 65535},
            {key: 'username', kind: 'text', label: 'User name', invalid: 'Enter your user name'},
            {key: 'password', keys: [], kind: 'secret', label: 'Password', bind: ['username', 'host', 'port']},
            {key: 'folder', kind: 'text', label: 'Folder', invalid: 'Enter a folder name such as INBOX'},
        ],
    },
    packages: {
        description: 'Tracking comes from Ship24, which covers most carriers. A free API key from ship24.com allows a few parcels a month; only tracking numbers are sent.',
        rows: [
            {key: 'api_key', keys: [], kind: 'secret', label: 'Ship24 API key', bound: 'https://api.ship24.com'},
            {key: 'parcels', kind: 'list', label: 'Tracking numbers, one per line (label=NUMBER to name them)'},
        ],
    },
    tasks: {
        description: 'Reads a todo.txt file (todotxt.org): priorities like (A) and due:2026-12-31 are understood. Widgetry never changes the file.',
        rows: [
            {key: 'file', kind: 'file', label: 'todo.txt file', invalid: 'Enter the full path of a file'},
            {key: 'count', kind: 'int', label: 'Tasks to show', min: 1, max: 10},
            {key: 'show_done', kind: 'switch', label: 'Show finished tasks'},
        ],
    },
    backup: {
        description: "Reads Déjà Dup's last backup time. For other tools, choose a file your backup touches when it finishes; its change time counts as the last backup.",
        rows: [
            {key: 'file', kind: 'file', label: 'Stamp file (optional)', invalid: 'Enter the full path of a file'},
            {key: 'warn_days', kind: 'int', label: 'Warn after (days)', min: 1, max: 90},
        ],
    },
    pomodoro: {
        description: 'Start, pause and skip from the card on the desktop. A notification marks the end of each session. After the last round comes a long break.',
        rows: [
            {key: 'work', kind: 'int', label: 'Focus (minutes)', min: 1, max: 180},
            {key: 'short_break', kind: 'int', label: 'Short break (minutes)', min: 1, max: 60},
            {key: 'long_break', kind: 'int', label: 'Long break (minutes)', min: 1, max: 120},
            {key: 'rounds', kind: 'int', label: 'Rounds before a long break', min: 1, max: 12},
            {key: 'notify', kind: 'switch', label: 'Notify when a session ends'},
        ],
    },
    clipboard: {
        description: 'Text you copy is kept in memory by the desktop only; it is never written to disk, and entries marked secret by password managers are skipped. Click an entry to copy it again.',
        rows: [
            {key: 'count', kind: 'int', label: 'Entries to show', min: 1, max: 10},
        ],
    },
    photo: {
        description: 'Shows JPEG, PNG and WebP files from one folder (not its subfolders). Click the picture for the next one. Leave the folder empty for your Pictures folder.',
        rows: [
            {key: 'directory', kind: 'file', label: 'Folder', folder: true, invalid: 'Enter the full path of a folder'},
            {key: 'interval', kind: 'int', label: 'Change every (seconds)', min: 10, max: 86400},
            {key: 'shuffle', kind: 'switch', label: 'Shuffle'},
            {key: 'show_caption', kind: 'switch', label: 'Show the file name'},
        ],
    },
    plugin: {
        description: 'Plugins are installed and reviewed with widgetry plugin install. A plugin can only fetch the hosts and read the files it declares. API 2 plugins may also run a declared command with your user permissions after approval; commands can read your files and secrets and use the network.',
        rows: [{key: 'plugin', keys: ['plugin', 'settings'], kind: 'plugin', label: 'Plugin'}],
    },
    radar: {
        description: 'Radar images come from RainViewer and the map imagery from NASA GIBS. Only the tiles around the city you choose are requested. Click the card to open the full radar map.',
        rows: [
            place,
            {key: 'area', kind: 'choice', label: 'Area',
                choices: [['local', 'Local (about 600 km)'], ['regional', 'Regional'], ['wide', 'Wide']]},
            {key: 'basemap', kind: 'choice', label: 'Map', choices: [['dark', 'City lights'], ['light', 'Satellite']]},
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
