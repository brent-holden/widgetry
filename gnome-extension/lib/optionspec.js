// The widget catalog and the per-type option rows, as data. The prefs forms
// are built from this table. Labels and choices follow the retired Python
// editor.
//
// Row kinds: switch, choice (choices: [[value, label]]), int (min, max),
// text (optionally checked against config.js TEXT_PATTERNS), list (one
// item per line, checked against LIST_OPTIONS), path (absolute), host
// (validated like config.js), zones (cities or IANA names) and place (a city
// with coordinates: keys lists every option it sets), server (a host name
// for a network service), file (empty or an absolute path) and secret (kept
// by credentials.js, never in config.json; tied to `bound` or to the `bind`
// option values joined with "|"). lookup is a help link: providerKey selects
// metadata in sources.js for provider-aware rows, or the row carries static
// `lookup` metadata (for example NOAA tides); it sets no option. hidden rows
// are options the editor does not show. records is a JSON-per-line list
// validated by config.js RECORD_OPTIONS; the editor reports bad lines instead
// of saving them. A record option whose RECORD_OPTIONS entry has `secret`
// (for example `services`) also gets one generated password row per valid
// record, stored as `<secret name>:<record id>` and bound to that record.

import {NOAA_STATION_LOOKUP} from './tides.js';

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
    alerts: ['Weather Alerts', 'US National Weather Service watches and warnings', 'dialog-warning-symbolic'],
    tides: ['Tides', 'NOAA high/low tide predictions and a 24-hour curve', 'mark-location-symbolic'],
    countdown: ['Countdown', 'Important dates with a local countdown', 'alarm-symbolic'],
    trash: ['Trash', 'Collection days from local rules or a calendar file', 'user-trash-symbolic'],
    domains: ['Domains', 'Registration and TLS certificate expiry for your sites', 'network-server-symbolic'],
    plex: ['Plex', 'Who is watching on your Plex or Tautulli server', 'video-display-symbolic'],
    jellyfin: ['Jellyfin / Emby', 'Who is watching on your Jellyfin or Emby server',
        'video-display-symbolic'],
    prometheus: ['Prometheus', 'PromQL checks, alerts, and Grafana health',
        'utilities-system-monitor-symbolic'],
    plex_load: ['Plex Server Load', 'Streams, transcodes, bandwidth, and optional host metrics',
        'utilities-system-monitor-symbolic'],
    inference: ['AI Inference', 'vLLM or llama-server health, model, and metrics, plus LiteLLM',
        'utilities-system-monitor-symbolic'],
    downloads: ['Downloads', 'SABnzbd or qBittorrent speed, queue, and recent failures',
        'folder-download-symbolic'],
    arr: ['Media Management', 'Sonarr and Radarr queue, upcoming episodes and movies, and health',
        'video-x-generic-symbolic'],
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
        description: 'Forecasts come from the provider you choose. City search, air quality, and ' +
            'stargazing stay on Open-Meteo. Only the coordinates of the city you choose are sent; ' +
            'no account or key is needed.',
        rows: [
            place,
            {key: 'weather_provider', kind: 'choice', label: 'Forecast provider',
                choices: [['open-meteo', 'Open-Meteo'], ['met-norway', 'MET Norway (yr.no)']]},
            {key: 'units', kind: 'choice', label: 'Units',
                choices: [['auto', 'Automatic'], ['celsius', 'Celsius'], ['fahrenheit', 'Fahrenheit']]},
            {key: 'units_fallback', kind: 'choice', label: 'Fallback for Automatic units',
                choices: [['celsius', 'Celsius'], ['fahrenheit', 'Fahrenheit']]},
            {key: 'show_forecast', kind: 'switch', label: 'Three-day forecast'},
        ],
    },
    wind: {
        description: 'Wind comes from Open-Meteo even when the Weather card uses another provider. ' +
            'Only the coordinates of the city you choose are sent; no account or key is needed. ' +
            'Click the card to open a live wind map.',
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
        description: 'Air quality comes from Open-Meteo even when the Weather card uses another ' +
            'provider. Pollen is reported in Europe only. Only the coordinates of the city you ' +
            'choose are sent.',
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
        description: 'Cloud cover comes from Open-Meteo even when the Weather card uses another ' +
            'provider; darkness and moonlight are calculated on this computer.',
        rows: [place],
    },
    transit: {
        description: 'MBTA and TfL use their own public data; Transitous is a free community service ' +
            'covering many countries. Choose an operator, then use the lookup link to find its stop ID.',
        rows: [
            {key: 'provider', kind: 'choice', label: 'Operator',
                choices: [['mbta', 'MBTA (Boston)'], ['tfl', 'TfL (London)'], ['transitous', 'Transitous (worldwide)']]},
            {key: 'stop', kind: 'text', label: 'Stop ID', providerKey: 'provider',
                invalid: {
                    mbta: 'Enter an MBTA stop ID such as place-pktrm',
                    tfl: 'Enter a TfL StopPoint ID such as 940GZZLUOXC',
                    transitous: 'Enter a Transitous stop ID such as de-DELFI_de:11000:900003201_G',
                }},
            {key: 'stop_lookup', keys: [], kind: 'lookup', providerKey: 'provider',
                label: 'Find your stop ID'},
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
        description: 'Install and review plugins in Settings, or see plugins/README.md in the Widgetry repository for the manual path. A plugin can only fetch the hosts and read the files it declares. API 2 plugins may also run a declared command with your user permissions after approval; commands can read your files and secrets and use the network.',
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
    alerts: {
        description: 'Active watches, warnings, and advisories from the US National Weather ' +
            'Service (api.weather.gov). Coverage is the United States and its territories; ' +
            'other countries are not covered yet. Only the coordinates of the city you ' +
            'choose are sent, with the Widgetry project user agent. Alerts are checked ' +
            'about every 15 minutes and never more often than the service allows.',
        rows: [
            place,
            {key: 'notify', kind: 'switch', label: 'Notify for new alerts'},
            {key: 'notify_severity', kind: 'choice', label: 'Notification threshold',
                choices: [
                    ['moderate', 'Moderate and higher'],
                    ['severe', 'Severe and higher'],
                    ['extreme', 'Extreme only'],
                ]},
        ],
    },
    tides: {
        description: 'Tide predictions come from NOAA CO-OPS for the station you choose. ' +
            'Times are shown in the station\'s local standard/daylight time, heights use the ' +
            'selected datum, and predictions are cached for the day. No account or key is needed.',
        rows: [
            {key: 'station', kind: 'text', label: 'NOAA station ID',
                invalid: 'Enter a NOAA station ID (letters and digits)'},
            {key: 'station_lookup', keys: [], kind: 'lookup', label: 'Find your NOAA station',
                lookup: NOAA_STATION_LOOKUP},
            {key: 'tide_units', kind: 'choice', label: 'Units',
                choices: [['english', 'Feet'], ['metric', 'Meters']]},
            {key: 'datum', kind: 'choice', label: 'Datum',
                choices: [
                    ['MLLW', 'Mean lower low water (MLLW)'],
                    ['MSL', 'Mean sea level (MSL)'],
                    ['MTL', 'Mean tide level (MTL)'],
                    ['MHW', 'Mean high water (MHW)'],
                    ['MLW', 'Mean low water (MLW)'],
                    ['NAVD', 'NAVD88'],
                    ['STND', 'Station datum'],
                ]},
            {key: 'show_curve', kind: 'switch', label: '24-hour tide curve'},
        ],
    },
    countdown: {
        description: 'Dates stay on this computer. Each line is a JSON event with a title, '
            + 'date (YYYY-MM-DD), optional time (HH:MM, default 00:00), optional yearly '
            + 'repeat, optional http(s) url, and optional notify flag. Yearly Feb 29 events '
            + 'happen only in leap years. One-shot events stay visible through their day, '
            + 'then archive.',
        rows: [
            {key: 'events', kind: 'records', label: 'Events (JSON, one per line)',
                hint: '{"title":"Release","date":"2026-12-31","time":"09:00",' +
                    '"yearly":true,"url":"https://example.com","notify":true}'},
        ],
    },
    trash: {
        description: 'Collection days are calculated on this computer. Rules are JSON lines: '
            + 'weekly (for example {"types":["trash"],"weekly":["mon","thu"]}), biweekly '
            + 'with an anchor date, or monthly days. Exceptions skip a date or replace its '
            + 'types. A local ICS file can add a municipal calendar; it is read from disk, '
            + 'never from the network.',
        rows: [
            {key: 'rules', kind: 'records', label: 'Collection rules (JSON, one per line)',
                hint: '{"types":["trash"],"weekly":["mon"]} · ' +
                    '{"types":["recycling"],"biweekly":"2026-01-05"} · ' +
                    '{"types":["yard"],"monthly":[1,15]}'},
            {key: 'exceptions', kind: 'records', label: 'Exception dates (JSON, one per line)',
                hint: '{"date":"2026-12-25","skip":true} · ' +
                    '{"date":"2026-12-26","types":["recycling"],"note":"One day late"}'},
            {key: 'ics_file', kind: 'file', label: 'Municipal calendar (ICS, optional)',
                invalid: 'Choose an ICS file'},
            {key: 'notify', kind: 'switch', label: 'Collection notifications'},
            {key: 'notify_when', kind: 'choice', label: 'Notify',
                choices: [
                    ['evening', 'Evening before'],
                    ['morning', 'Morning of'],
                    ['both', 'Evening before and morning of'],
                ]},
        ],
    },
    domains: {
        description: 'Registration expiry comes from public RDAP (rdap.org redirects to the ' +
            'registry), with a manual date fallback for TLDs that do not publish it. ' +
            'TLS certificates are checked by a direct connection to each host:port; ' +
            'an invalid certificate is rejected and recorded as data, never accepted ' +
            'globally or retried insecurely. Results are cached for a day. No registrar ' +
            'account is used and no registrar page is scraped.',
        rows: [
            {key: 'domains', kind: 'records', label: 'Domains (JSON, one per line)',
                hint: '{"host":"example.com"} · ' +
                    '{"host":"example.com","port":8443,"expires":"2027-01-15","name":"Example"}'},
            {key: 'warn_days', kind: 'int', label: 'Registration warning (days)', min: 1, max: 90},
            {key: 'tls_warn_days', kind: 'int', label: 'TLS warning (days)', min: 1, max: 365},
            {key: 'notify', kind: 'switch', label: 'Expiry notifications'},
        ],
    },
    plex: {
        description: 'Shows who is watching on your Plex Media Server or Tautulli. ' +
            'Plex uses the server URL and an X-Plex-Token header; Tautulli uses its ' +
            'API key. The secret is kept in ~/.local/state/widgetry and is only sent ' +
            'to the source and address it was entered for. The card refreshes every ' +
            '10 seconds by default (5-60 seconds). Optional posters are cached locally.',
        rows: [
            {key: 'media_provider', kind: 'choice', label: 'Source',
                choices: [['plex', 'Plex'], ['tautulli', 'Tautulli']]},
            {key: 'url', kind: 'text', label: 'Server address',
                invalid: 'Enter an address such as http://127.0.0.1:32400'},
            {key: 'token', keys: [], kind: 'secret', label: 'Plex token / Tautulli API key',
                bind: ['media_provider', 'url']},
            {key: 'show_users', kind: 'switch', label: 'Show user names'},
            {key: 'show_art', kind: 'switch', label: 'Poster art'},
        ],
    },
    jellyfin: {
        description: 'Shows who is watching on your Jellyfin or Emby server. ' +
            'Both use the server URL and an X-Emby-Token header. The token is kept ' +
            'in ~/.local/state/widgetry and is only sent to the source and address ' +
            'it was entered for. The card refreshes every 10 seconds by default ' +
            '(5-60 seconds). Optional posters are cached locally.',
        rows: [
            {key: 'media_provider', kind: 'choice', label: 'Source',
                choices: [['jellyfin', 'Jellyfin'], ['emby', 'Emby']]},
            {key: 'url', kind: 'text', label: 'Server address',
                invalid: 'Enter an address such as http://127.0.0.1:8096'},
            {key: 'token', keys: [], kind: 'secret', label: 'Jellyfin / Emby API key',
                bind: ['media_provider', 'url']},
            {key: 'show_users', kind: 'switch', label: 'Show user names'},
            {key: 'show_art', kind: 'switch', label: 'Poster art'},
        ],
    },
    prometheus: {
        description: 'Runs one instant PromQL query per check against your Prometheus ' +
            'server and shows OK, warning, critical, no data, or the failure for each, ' +
            'with a short history kept only in memory. Checks are JSON lines with a ' +
            'label and query, plus optional unit, warn, critical, and link (for example ' +
            'a Grafana panel). If critical is below warn, low values are bad (warn 1 and ' +
            'critical 0 for an "up" check); otherwise high values are bad. A row opens ' +
            'its link or the Prometheus graph for its query. The optional Grafana token ' +
            'is stored in ~/.local/state/widgetry and sent only to the Grafana address. ' +
            'HTTP is used only when you enter an http:// address; HTTPS certificates are ' +
            'always verified.',
        rows: [
            {key: 'url', kind: 'text', label: 'Prometheus address',
                invalid: 'Enter an address such as http://127.0.0.1:9091'},
            {key: 'checks', kind: 'records', label: 'Checks (JSON, one per line)',
                hint: '{"label":"Down targets","query":"count(up == 0) or vector(0)",' +
                    '"warn":1,"critical":3} · ' +
                    '{"label":"vLLM","query":"sum(nomad_nomad_job_summary_running' +
                    '{exported_job=\\"vllm\\"}) or vector(0)","warn":1,"critical":0}'},
            {key: 'show_alerts', kind: 'switch', label: 'Alert summary'},
            {key: 'grafana_url', kind: 'text', label: 'Grafana address (optional)',
                invalid: 'Enter an address such as http://127.0.0.1:3000'},
            {key: 'grafana_token', keys: [], kind: 'secret',
                label: 'Grafana API token (optional, for alerts)', bind: ['grafana_url']},
            {key: 'grafana_dashboard', kind: 'text',
                label: 'Dashboard URL for the card (optional)',
                invalid: 'Enter a full http(s) dashboard or panel address'},
        ],
    },
    plex_load: {
        description: 'Shows how busy your Plex server is: active streams, direct play ' +
            'versus transcoding, and the total bandwidth Plex or Tautulli reports. ' +
            'Plex uses an X-Plex-Token header; Tautulli uses its API key. The secret is ' +
            'kept in ~/.local/state/widgetry and is only sent to the source and address ' +
            'it was entered for. Plex does not report host CPU, memory, or GPU use; for ' +
            'those, add a Prometheus address and PromQL checks (JSON lines with label, ' +
            'query, and optional unit, warn, critical, and link). Thresholds of 0 are ' +
            'off. History is kept only in memory. HTTPS certificates are always verified.',
        rows: [
            {key: 'media_provider', kind: 'choice', label: 'Source',
                choices: [['plex', 'Plex'], ['tautulli', 'Tautulli']]},
            {key: 'url', kind: 'text', label: 'Server address',
                invalid: 'Enter an address such as http://127.0.0.1:32400'},
            {key: 'token', keys: [], kind: 'secret', label: 'Plex token / Tautulli API key',
                bind: ['media_provider', 'url']},
            {key: 'transcode_warn', kind: 'int', label: 'Transcodes warning (0 = off)',
                min: 0, max: 50},
            {key: 'transcode_critical', kind: 'int', label: 'Transcodes critical (0 = off)',
                min: 0, max: 50},
            {key: 'bandwidth_warn', kind: 'int', label: 'Bandwidth warning, Mbps (0 = off)',
                min: 0, max: 100000},
            {key: 'bandwidth_critical', kind: 'int', label: 'Bandwidth critical, Mbps (0 = off)',
                min: 0, max: 100000},
            {key: 'prometheus_url', kind: 'text', label: 'Prometheus address (optional)',
                invalid: 'Enter an address such as http://127.0.0.1:9091'},
            {key: 'checks', kind: 'records', label: 'Host checks (JSON, one per line)',
                hint: '{"label":"CPU","query":"avg(nomad_client_host_cpu_total_percent)",' +
                    '"unit":"%","warn":80,"critical":95} · ' +
                    '{"label":"Memory","query":"100 * sum(nomad_client_host_memory_used) / ' +
                    'sum(nomad_client_host_memory_total)","unit":"%","warn":85,"critical":95}'},
            {key: 'grafana_dashboard', kind: 'text',
                label: 'Grafana dashboard URL (optional)',
                invalid: 'Enter a full http(s) dashboard or panel address'},
        ],
    },
    inference: {
        description: 'Shows whether your vLLM or llama-server backend is ready, which ' +
            'model it serves, and, when its /metrics reports them, active requests, ' +
            'latency, tokens per second, and KV cache use. Only status endpoints are read ' +
            '(/health, /v1/models, /metrics); no prompt or completion is ever sent. A ' +
            'backend that stops answering shows as Starting for the startup grace period ' +
            '(vLLM can take 15–20 minutes to load), then Down. LiteLLM is checked with ' +
            'its public readiness probe and needs no key. The optional API key is kept in ' +
            '~/.local/state/widgetry and is only sent to the backend address it was ' +
            'entered for. For GPU or VRAM use, add a Prometheus address and PromQL checks. ' +
            'HTTPS certificates are always verified.',
        rows: [
            {key: 'backend', kind: 'choice', label: 'Backend',
                choices: [['auto', 'Detect automatically'], ['vllm', 'vLLM'],
                    ['llamacpp', 'llama-server (llama.cpp)']]},
            {key: 'url', kind: 'text', label: 'Backend address',
                invalid: 'Enter an address such as http://127.0.0.1:8000'},
            {key: 'token', keys: [], kind: 'secret', label: 'Backend API key (optional)',
                bind: ['url']},
            {key: 'startup_minutes', kind: 'int', label: 'Startup grace, minutes',
                min: 1, max: 120},
            {key: 'litellm_url', kind: 'text', label: 'LiteLLM address (optional)',
                invalid: 'Enter an address such as http://127.0.0.1:4000'},
            {key: 'webui_url', kind: 'text', label: 'Open WebUI address (optional)',
                invalid: 'Enter an address such as http://127.0.0.1:3000'},
            {key: 'prometheus_url', kind: 'text', label: 'Prometheus address (optional)',
                invalid: 'Enter an address such as http://127.0.0.1:9091'},
            {key: 'checks', kind: 'records', label: 'GPU / host checks (JSON, one per line)',
                hint: '{"label":"GPU","query":"<your GPU exporter utilization gauge>",' +
                    '"unit":"%","warn":90,"critical":98}'},
            {key: 'grafana_dashboard', kind: 'text',
                label: 'Grafana dashboard URL (optional)',
                invalid: 'Enter a full http(s) dashboard or panel address'},
        ],
    },
    downloads: {
        description: 'Shows your SABnzbd or qBittorrent download speed, queue, time left, ' +
            'and paused, stalled, disk-full, or failed downloads. Read-only: nothing is ' +
            'paused, resumed, added, or deleted. SABnzbd needs its API key (Config > ' +
            'General); its API requires the key in the request address, so Widgetry ' +
            'never logs or caches that address. qBittorrent signs in with your Web UI ' +
            'user name and password; the session cookie is kept only in memory. Leave ' +
            'them empty if qBittorrent skips authentication for this computer. The ' +
            'secret is kept in ~/.local/state/widgetry and is only sent to the client ' +
            'and address it was entered for. HTTPS certificates are always verified.',
        rows: [
            {key: 'download_client', kind: 'choice', label: 'Client',
                choices: [['sabnzbd', 'SABnzbd'], ['qbittorrent', 'qBittorrent']]},
            {key: 'url', kind: 'text', label: 'Web UI address',
                invalid: 'Enter an address such as http://127.0.0.1:8080'},
            {key: 'username', kind: 'text', label: 'qBittorrent user name (optional)',
                invalid: 'Enter a user name without control characters'},
            {key: 'token', keys: [], kind: 'secret', label: 'SABnzbd API key / qBittorrent password',
                bind: ['download_client', 'url']},
            {key: 'count', kind: 'int', label: 'Downloads to show', min: 1, max: 10},
        ],
    },
    arr: {
        description: 'Shows the download queue, upcoming episodes and movies, and health ' +
            'warnings from one or more Sonarr and Radarr servers (Sonarr v3/v4, Radarr ' +
            'v3/v4/v5; API v3). ' +
            'Read-only: nothing is searched, grabbed, or removed. Add one line per server; ' +
            'each gets its own API key row below once the line is valid (Settings > ' +
            'General > Security in Sonarr or Radarr). Keys are sent only in an X-Api-Key ' +
            'header to the address of their own line, are kept in ~/.local/state/widgetry, ' +
            'and are never written to config.json or logs. Widgetry adds an "id" to each ' +
            'line so its key stays with it. One unreachable server never blanks the card. ' +
            'HTTPS certificates are always verified.',
        rows: [
            {key: 'services', kind: 'records', label: 'Servers (JSON, one per line)',
                hint: '{"kind":"sonarr","url":"http://127.0.0.1:8989"}  or  ' +
                    '{"kind":"radarr","url":"http://127.0.0.1:7878","name":"Movies"}; ' +
                    'add "enabled":false to pause one'},
            {key: 'days', kind: 'int', label: 'Upcoming days', min: 1, max: 31},
            {key: 'count', kind: 'int', label: 'Rows to show', min: 1, max: 10},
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

// Every option key a row sets. Non-option rows (the approval and lookup
// helpers) contribute none.
export function rowKeys(row) {
    if (row.kind === 'approval' || row.kind === 'lookup')
        return [];
    return row.keys ?? [row.key];
}
