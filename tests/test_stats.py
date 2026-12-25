from __future__ import annotations

from pathlib import Path

import pytest

from widgetry.stats import (
    CpuTimes,
    NetworkCounters,
    StatsCollector,
    cpu_percent,
    disk_usage,
    format_bytes,
    format_duration,
    format_rate,
    network_rates,
    read_battery,
    read_cpu_times,
    read_loadavg,
    read_memory,
    read_network,
    read_network_interfaces,
    read_os_release,
    read_temperature,
    read_uptime,
    snapshot_text,
)


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def make_proc(root: Path) -> Path:
    write(root / "stat", "cpu  100 0 50 200 10 0 0 0 0 0\n")
    write(
        root / "meminfo",
        "MemTotal:       16000000 kB\n"
        "MemFree:         2000000 kB\n"
        "MemAvailable:    6000000 kB\n",
    )
    write(
        root / "net" / "dev",
        "Inter-|   Receive                                                |  Transmit\n"
        " face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\n"
        "    lo: 999999 0 0 0 0 0 0 0 999999 0 0 0 0 0 0 0\n"
        "  eth0: 1000 0 0 0 0 0 0 0 2000 0 0 0 0 0 0 0\n"
        " wlan0: 3000 0 0 0 0 0 0 0 4000 0 0 0 0 0 0 0\n",
    )
    write(root / "uptime", "90061.25 1234.5\n")
    write(root / "loadavg", "0.50 0.75 1.00 1/100 123\n")
    return root


def test_cpu_times_and_percent(tmp_path):
    proc = make_proc(tmp_path)
    first = read_cpu_times(proc)
    assert first == CpuTimes(total=360, idle=210)
    write(proc / "stat", "cpu  200 0 100 400 20 0 0 0 0 0\n")
    second = read_cpu_times(proc)
    assert second == CpuTimes(total=720, idle=420)
    assert cpu_percent(first, second) == 41.7
    assert cpu_percent(first, first) == 0.0


def test_memory_uses_available_not_free(tmp_path):
    proc = make_proc(tmp_path)
    memory = read_memory(proc)
    assert memory["total"] == 16_000_000 * 1024
    assert memory["available"] == 6_000_000 * 1024
    assert memory["used"] == 10_000_000 * 1024
    assert memory["percent"] == 62.5


def test_network_excludes_loopback_and_computes_rates(tmp_path):
    proc = make_proc(tmp_path)
    counters = read_network(proc)
    assert counters == NetworkCounters(received=4000, transmitted=6000)
    rates = network_rates(
        counters,
        NetworkCounters(received=9000, transmitted=11000),
        2.0,
    )
    assert rates == {
        "received_per_second": 2500.0,
        "transmitted_per_second": 2500.0,
    }
    assert network_rates(counters, counters, 0)["received_per_second"] == 0.0


def test_network_excludes_vpn_and_virtual_interfaces(tmp_path):
    proc = tmp_path / "proc"
    lines = ["Inter-|   Receive                                                |  Transmit",
             " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed"]
    for name, received, transmitted in (
        ("lo", 1, 1), ("eth0", 1000, 2000), ("wg0", 5000, 5000),
        ("docker0", 10, 10), ("veth123", 10, 10), ("br-abc", 10, 10),
        ("virbr0", 10, 10), ("tailscale0", 10, 10),
    ):
        lines.append(
            f"{name}: {received} 0 0 0 0 0 0 0 {transmitted} 0 0 0 0 0 0 0"
        )
    write(proc / "net" / "dev", "\n".join(lines) + "\n")
    assert read_network(proc) == NetworkCounters(received=1000, transmitted=2000)


def test_network_explicit_interfaces_include_virtual_and_skip_others(tmp_path):
    proc = tmp_path / "proc"
    lines = ["Inter-|   Receive                                                |  Transmit",
             " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed"]
    for name, received, transmitted in (
        ("lo", 1, 1), ("eth0", 1000, 2000), ("wlan0", 3000, 4000),
        ("wg0", 5000, 6000), ("docker0", 10, 10),
    ):
        lines.append(
            f"{name}: {received} 0 0 0 0 0 0 0 {transmitted} 0 0 0 0 0 0 0"
        )
    write(proc / "net" / "dev", "\n".join(lines) + "\n")

    # Empty selection keeps the automatic physical total.
    assert read_network(proc) == NetworkCounters(received=4000, transmitted=6000)
    # An explicit selection is exact, even for loopback and VPN names.
    assert read_network(proc, ("wg0",)) == NetworkCounters(received=5000, transmitted=6000)
    assert read_network(proc, ("lo", "eth0")) == NetworkCounters(
        received=1001, transmitted=2001
    )
    assert read_network(proc, ("missing0",)) == NetworkCounters(received=0, transmitted=0)

    counters = read_network_interfaces(proc, ("wlan0", "wg0", "missing0"))
    assert counters == {
        "wlan0": NetworkCounters(received=3000, transmitted=4000),
        "wg0": NetworkCounters(received=5000, transmitted=6000),
    }
    assert set(read_network_interfaces(proc)) == {"lo", "eth0", "wlan0", "wg0", "docker0"}


def test_uptime_and_load(tmp_path):
    proc = make_proc(tmp_path)
    assert read_uptime(proc) == 90061.25
    assert read_loadavg(proc) == (0.50, 0.75, 1.00)


def test_battery_reads_first_real_battery(tmp_path):
    sys_root = tmp_path / "sys"
    write(sys_root / "class/power_supply/AC/type", "Mains\n")
    write(sys_root / "class/power_supply/BAT0/type", "Battery\n")
    write(sys_root / "class/power_supply/BAT0/capacity", "87\n")
    write(sys_root / "class/power_supply/BAT0/status", "Charging\n")
    assert read_battery(sys_root) == {
        "name": "BAT0",
        "percent": 87,
        "status": "Charging",
        "charging": True,
        "full": False,
    }


def test_battery_returns_none_without_battery(tmp_path):
    assert read_battery(tmp_path / "empty") is None


def test_temperature_prefers_cpu_sensor(tmp_path):
    sys_root = tmp_path / "sys"
    write(sys_root / "class/thermal/thermal_zone0/type", "acpitz\n")
    write(sys_root / "class/thermal/thermal_zone0/temp", "45000\n")
    write(sys_root / "class/thermal/thermal_zone1/type", "x86_pkg_temp\n")
    write(sys_root / "class/thermal/thermal_zone1/temp", "61500\n")
    reading = read_temperature(sys_root)
    assert reading is not None
    assert reading["sensor"] == "x86_pkg_temp"
    assert reading["celsius"] == 61.5
    assert reading["all"] == {"acpitz": 45.0, "x86_pkg_temp": 61.5}


def test_os_release_handles_quotes(tmp_path):
    path = tmp_path / "os-release"
    write(path, 'NAME=Fedora\nPRETTY_NAME="Fedora Linux 45 (Workstation Edition)"\n')
    assert read_os_release(path)["PRETTY_NAME"] == "Fedora Linux 45 (Workstation Edition)"


def test_disk_usage_real_temp_directory(tmp_path):
    usage = disk_usage(str(tmp_path))
    assert usage["total"] > 0
    assert usage["free"] >= 0
    assert 0 <= usage["percent"] <= 100


def test_formatting_helpers():
    assert format_bytes(999) == "999 B"
    assert format_bytes(1500) == "1.5 KB"
    assert format_bytes(2_500_000) == "2.5 MB"
    assert format_rate(1500) == "1.5 KB/s"
    assert format_duration(60) == "1m"
    assert format_duration(3660) == "1h 1m"
    assert format_duration(90061) == "1d 1h"


def test_collector_with_fake_roots(tmp_path):
    proc = make_proc(tmp_path / "proc")
    sys_root = tmp_path / "sys"
    write(sys_root / "class/power_supply/BAT0/type", "Battery\n")
    write(sys_root / "class/power_supply/BAT0/capacity", "50\n")
    write(sys_root / "class/power_supply/BAT0/status", "Discharging\n")
    os_release = tmp_path / "os-release"
    write(os_release, 'PRETTY_NAME="Fedora Test"\n')
    collector = StatsCollector(
        proc_root=proc,
        sys_root=sys_root,
        disk_path=str(tmp_path),
        os_release_path=os_release,
    )
    first = collector.snapshot()
    assert first["cpu"]["percent"] == 0.0
    assert first["system"]["os"] == "Fedora Test"
    assert first["battery"]["percent"] == 50
    write(proc / "stat", "cpu  200 0 100 400 20 0 0 0 0 0\n")
    second = collector.snapshot()
    assert second["cpu"]["percent"] == 41.7
    assert "CPU:" in snapshot_text(second)
    assert "Battery: 50%" in snapshot_text(second)