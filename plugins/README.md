# Widgetry plugins

A plugin is one `manifest.json`. It declares where its data comes from and
how the card shows it. API 1 plugins cannot run code. API 2 plugins may also
declare a static command, which runs only after you approve its exact
argument list. Commands run on this computer with your user permissions: they
can read your files and secrets and use the network. See
[Installing manually](#installing-manually).

## Examples

| Plugin | Shows | Data |
| --- | --- | --- |
| [hacker-news](hacker-news/manifest.json) | Front-page stories (list) | `hn.algolia.com` |
| [crypto-price](crypto-price/manifest.json) | A coin's spot price (big value) | `api.coinbase.com` |
| [status-file](status-file/manifest.json) | Lines your scripts write (list) | `~/.cache/widgetry-status.txt` |

## Installing manually

1. Copy the plugin's `manifest.json` to
   `~/.local/share/widgetry/plugins/<id>/manifest.json`.
2. Record your review of that exact file in
   `~/.local/state/widgetry/plugins.json`:

   ```json
   {"version": 1, "plugins": {"<id>": {"sha256": "<sha256sum of manifest.json>"}}}
   ```

   The hash is the output of
   `sha256sum ~/.local/share/widgetry/plugins/<id>/manifest.json`. The card
   stays disabled until the recorded hash matches the file, so review the
   manifest before recording it.
3. In Settings, add a **Community Widget** and choose the plugin.

API 2 command plugins cannot be approved without the retired CLI until
Settings gains plugin approval; their commands do not run until then.

## Manifest (API 1 and API 2)

```json
{
  "api": 1,
  "id": "my-plugin",
  "name": "My Plugin",
  "description": "One line about it",
  "version": "1.0.0",
  "author": "You",
  "homepage": "https://example.org/",
  "icon": "application-x-addon-symbolic",
  "refresh": 600,
  "permissions": {"hosts": ["api.example.org"], "files": []},
  "settings": [
    {"key": "city", "kind": "text", "label": "City", "default": "Boston", "pattern": "[A-Za-z ]{1,40}", "max_length": 40},
    {"key": "count", "kind": "int", "label": "Rows", "default": 5, "min": 1, "max": 10},
    {"key": "metric", "kind": "switch", "label": "Metric units", "default": true},
    {"key": "kind", "kind": "choice", "label": "Kind", "default": "a", "choices": [["a", "First"], ["b", "Second"]]}
  ],
  "source": {"type": "http-json", "url": "https://api.example.org/v1/{settings.city}"},
  "view": {"layout": "big", "value": "{data.temp|round}°", "primary": "{data.summary}"}
}
```

- `id`: lower-case letters, digits, `.`, `_`, `-` (at most 64). It names the
  plugin's folder.
- `refresh`: the shortest interval between fetches, 60–86400 seconds.
- `permissions.hosts`: every host the plugin may contact (up to 8). The
  `source.url` host must be one of them and cannot come from a setting.
- `permissions.files`: absolute paths or `~/…` paths the plugin may read.
- `settings`: up to 12, of kind `text` (optional `pattern`, a regular
  expression the whole value must match, and `max_length`), `int` (`min`,
  `max`), `switch` or `choice` (`[value, label]` pairs). Each needs a valid
  `default`. They appear in the editor and fill `{settings.KEY}`.

### Sources

- `{"type": "http-json", "url": "…"}`: a GET request expecting JSON.
  `{settings.KEY}` in the address is URL-encoded and may only appear after
  the host. Redirects are followed for at most 5 hops and only while every
  hop stays on a host in `permissions.hosts`; a redirect anywhere else is
  blocked and the card shows "Redirect blocked", so list only hosts you
  trust.
- `{"type": "file", "path": "~/…", "format": "json"}`: a local JSON file
  (at most 1 MB). With `"format": "text"`, `data.text` is the text and
  `data.lines` its non-blank lines (up to 50).

### API 2 command sources

An API 2 manifest may declare up to four static commands and use one as its
source:

```json
{
  "api": 2,
  "permissions": {"hosts": [], "files": [], "commands": [["my-script", "--json"]]},
  "source": {"type": "command", "argv": ["my-script", "--json"], "format": "json"}
}
```

- `permissions.commands`: up to 4 argv arrays; each has 1–16 arguments of
  1–512 printable characters (no Unicode control/format characters).
- `source.argv` must deep-equal one of those arrays. There is no
  `{settings.*}` interpolation: the command is static.
- `source.format` is `json` (default) or `text`, like a file source.
- **Commands are not sandboxed.** An approved command runs on this computer
  with your user permissions and can read your files and secrets and use the
  network. Review the exact argv before approving it.
- Review and approval are separate. Approval records the exact argv: the
  command does not run until it is approved, and changing the argv requires a
  new approval. The retired CLI used to record approvals; until Settings gains
  plugin approval, API 2 command plugins cannot be approved and their commands
  do not run.

### Views

`{"layout": "big", "value": "…", "primary": "…", "link": "https://…"}`

`{"layout": "list", "items": "data.results", "count": "{settings.count}",
"row": {"label": "…", "value": "…", "detail": "…", "link": "…"},
"headline": "…", "headline_detail": "…", "empty": "…", "link": "…"}`

`items` is a path to an array in the data; up to 10 rows are shown. Links must
be `http(s)` addresses; they open when the card or row is clicked.

### Templates

`{path|filter|filter}` inserts a value; `{{` and `}}` are literal braces.
Paths start with `data`, `settings`, and in list rows also `item` and `index`
(1-based), and use `.` for keys and array positions (`data.list.0.name`).
Missing values insert nothing; objects and arrays insert nothing.

| Filter | Does |
| --- | --- |
| `round` | Rounds to a whole number (halves up) |
| `round1` | One decimal place |
| `percent` | 0.25 → `25%` |
| `thousands` | 1234567.8 → `1,234,568` |
| `upper`, `lower` | Changes case |
