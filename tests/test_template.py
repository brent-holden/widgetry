from __future__ import annotations

from datetime import datetime

from widgetry import conky
from widgetry.template import render_template

SNAPSHOT = {
    "cpu": {"percent": 42, "load": [1.5, 1.0, 0.5]},
    "memory": {"used": 4_000_000_000, "total": 16_000_000_000,
               "available": 12_000_000_000, "percent": 25},
    "network": {"received_per_second": 1500, "transmitted_per_second": 2500},
    "battery": {"percent": 80, "status": "Discharging"},
    "temperature": {"celsius": 55},
    "system": {"hostname": "host", "kernel": "6.0"},
    "uptime": 3661,
    "disk": {"used": 1, "free": 2, "total": 3},
}


def test_template_substitutes_snapshot_values_and_strips_style():
    text = "${color red}CPU ${cpu}% ${alignr}$memperc%\n$time"
    rendered = render_template(text, SNAPSHOT, datetime(2026, 12, 24, 9, 8, 7))
    assert rendered == "CPU 42% 25%\n09:08"


def test_template_supports_common_conky_variables_and_unknown_marker():
    rendered = render_template(
        "${mem} ${memmax} ${downspeed} ${upspeed} ${uptime} ${battery_percent} "
        "${kernel} ${hostname} ${loadavg} ${fs_free /} ${nope}",
        SNAPSHOT,
        datetime(2026, 1, 1),
    )
    assert "4.0 GB" in rendered
    assert "1.5 KB/s" in rendered and "2.5 KB/s" in rendered
    assert "1h 1m" in rendered
    assert "80" in rendered and "6.0" in rendered and "host" in rendered
    assert "1.50 1.00 0.50" in rendered
    assert "2 B" in rendered
    assert "?nope" in rendered


def test_template_does_not_execute_commands():
    assert render_template("${exec echo hi}", SNAPSHOT) == "?exec"
    assert render_template("${lua foo}", SNAPSHOT) == ""


def test_conky_parser_reads_lua_text_and_placement():
    parsed = conky.parse_conky("""
        conky.config = {
            alignment = 'bottom_right',
            gap_x = 24,
            gap_y = 48,
            minimum_width = 300,
            update_interval = 3,
        };
        conky.text = [[
        ${color white}$time
        CPU $cpu%
        ${exec echo no}
        ]];
    """)
    assert parsed["anchor"] == "bottom-right"
    assert (parsed["x"], parsed["y"], parsed["width"]) == (24, 48, 300)
    assert parsed["refresh"] == 3
    assert "${color white}$time" in parsed["template"]
    assert "?exec" in parsed["template"]
    assert any("Command" in warning for warning in parsed["warnings"])


def test_conky_parser_reads_legacy_text_section():
    parsed = conky.parse_conky("alignment top_left\nTEXT\nhello $cpu\n")
    assert parsed["template"] == "hello $cpu"
    assert parsed["anchor"] == "top-left"