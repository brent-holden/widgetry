"""Import a useful subset of a Conky configuration as a Template widget.

This is a text parser, not a Lua interpreter: no configuration is executed.
Unsupported directives are reported so the user can replace them.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

ANCHOR_MAP = {
    "top_left": "top-left",
    "top_right": "top-right",
    "bottom_left": "bottom-left",
    "bottom_right": "bottom-right",
    "top_middle": "top-left",
    "bottom_middle": "bottom-left",
    "middle_left": "top-left",
    "middle_right": "top-right",
    "middle_middle": "top-left",
    "none": "top-left",
}


def _number(value: str, fallback: float) -> float:
    try:
        return float(value)
    except ValueError:
        return fallback


def _extract_template(text: str) -> str:
    # Lua long-string forms used by Conky: [[...]] and [=[...]=].
    match = re.search(r"conky\.text\s*=\s*\[(=*)\[(.*?)\]\1\]", text, re.DOTALL)
    if match:
        return match.group(2).strip("\n")
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if line.strip().upper() == "TEXT":
            return "\n".join(lines[index + 1:]).strip("\n")
    return ""


def _settings(text: str) -> dict[str, str]:
    values: dict[str, str] = {}
    for match in re.finditer(r"(\w+)\s*=\s*(?:'([^']*)'|\"([^\"]*)\"|([\w.-]+))", text):
        key = match.group(1)
        value = next(group for group in match.groups()[1:] if group is not None)
        values[key] = value
    return values


def parse_conky(text: str) -> dict[str, Any]:
    settings = _settings(text)
    template = _extract_template(text)
    warnings: list[str] = []
    if not template:
        warnings.append("No Conky TEXT section was found")
    if re.search(r"\$\{?(?:exec|execi|execpi|lua|lua_parse|texeci)\b", template):
        warnings.append("Command and Lua directives were replaced with ?exec; "
                        "use an approved Command widget instead")
        template = re.sub(r"\$\{?(?:exec|execi|execpi|lua|lua_parse|texeci)\b[^}]*\}?",
                          "?exec", template)
    alignment = settings.get("alignment", "top_left")
    anchor = ANCHOR_MAP.get(alignment, "top-left")
    if alignment not in ANCHOR_MAP:
        warnings.append(f"Unknown alignment {alignment!r}; using top-left")
    x = max(0, int(_number(settings.get("gap_x", "32"), 32)))
    y = max(0, int(_number(settings.get("gap_y", "32"), 32)))
    width = int(_number(settings.get("minimum_width", "250"), 250))
    width = max(140, min(640, width))
    refresh = max(0.25, min(86400.0, _number(settings.get("update_interval", "2"), 2.0)))
    return {
        "template": template,
        "anchor": anchor,
        "x": x,
        "y": y,
        "width": width,
        "refresh": refresh,
        "warnings": warnings,
    }


def parse_file(path: str | Path) -> dict[str, Any]:
    return parse_conky(Path(path).read_text(encoding="utf-8", errors="replace"))