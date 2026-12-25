"""Small, dependency-free Linux system statistics readers.

Every parser accepts an alternate proc/sys root so it can be tested without
touching the host.  The GNOME Shell extension has equivalent readers in
JavaScript; the Python versions power ``widgetry snapshot`` and the preview.
"""

from __future__ import annotations

import os
import platform
import shlex
import shutil
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any


@dataclass(frozen=True)
class CpuTimes:
    total: int
    idle: int


@dataclass(frozen=True)
class NetworkCounters:
    received: int
    transmitted: int


def _read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8", errors="replace")


def read_cpu_times(proc_root: Path | str = "/proc") -> CpuTimes:
    line = _read_text(Path(proc_root) / "stat").splitlines()[0]
    fields = line.split()
    if not fields or fields[0] != "cpu" or len(fields) < 5:
        raise ValueError("malformed /proc/stat CPU line")
    values = [max(0, int(value)) for value in fields[1:]]
    idle = values[3] + (values[4] if len(values) > 4 else 0)
    return CpuTimes(total=sum(values), idle=idle)


def cpu_percent(previous: CpuTimes, current: CpuTimes) -> float:
    total_delta = current.total - previous.total
    idle_delta = current.idle - previous.idle
    if total_delta <= 0:
        return 0.0
    busy = max(0.0, min(1.0, (total_delta - idle_delta) / total_delta))
    return round(busy * 100.0, 1)


def read_memory(proc_root: Path | str = "/proc") -> dict[str, int | float]:
    values: dict[str, int] = {}
    for line in _read_text(Path(proc_root) / "meminfo").splitlines():
        if ":" not in line:
            continue
        key, remainder = line.split(":", 1)
        fields = remainder.strip().split()
        if fields and fields[0].isdigit():
            values[key] = int(fields[0]) * 1024
    total = values.get("MemTotal", 0)
    available = values.get("MemAvailable", values.get("MemFree", 0))
    used = max(0, total - available)
    return {
        "total": total,
        "available": available,
        "used": used,
        "percent": round(used * 100.0 / total, 1) if total else 0.0,
    }


# Loopback, VPN tunnels, and container/VM plumbing. These can double-count
# traffic that already crosses the physical interface.
VIRTUAL_INTERFACE_PREFIXES = (
    "lo", "tun", "tap", "wg", "tailscale", "zt", "docker", "podman",
    "veth", "br-", "virbr", "vnet", "cni", "flannel", "cali", "kube",
    "lxc", "lxd", "dummy", "ifb", "vxlan", "geneve", "gre", "gretap",
    "erspan", "sit", "ip6tnl",
)


def is_virtual_interface(name: str) -> bool:
    return name.strip().lower().startswith(VIRTUAL_INTERFACE_PREFIXES)


def _network_counters(proc_root: Path | str) -> dict[str, NetworkCounters]:
    counters: dict[str, NetworkCounters] = {}
    for line in _read_text(Path(proc_root) / "net" / "dev").splitlines()[2:]:
        if ":" not in line:
            continue
        interface, remainder = line.split(":", 1)
        name = interface.strip()
        fields = remainder.split()
        if name and len(fields) >= 9:
            counters[name] = NetworkCounters(
                received=int(fields[0]), transmitted=int(fields[8])
            )
    return counters


def read_network_interfaces(
    proc_root: Path | str = "/proc", interfaces: tuple[str, ...] | list[str] = ()
) -> dict[str, NetworkCounters]:
    """Counters by interface name, including virtual ones.

    With no names, every interface is returned. With names, exactly those
    that exist are returned, in the requested order.
    """

    counters = _network_counters(proc_root)
    if not interfaces:
        return counters
    return {name: counters[name] for name in interfaces if name in counters}


def read_network(
    proc_root: Path | str = "/proc", interfaces: tuple[str, ...] | list[str] = ()
) -> NetworkCounters:
    if interfaces:
        selected = read_network_interfaces(proc_root, interfaces).values()
        return NetworkCounters(
            received=sum(counter.received for counter in selected),
            transmitted=sum(counter.transmitted for counter in selected),
        )
    received = 0
    transmitted = 0
    for interface, counters in _network_counters(proc_root).items():
        if is_virtual_interface(interface):
            continue
        received += counters.received
        transmitted += counters.transmitted
    return NetworkCounters(received=received, transmitted=transmitted)


def network_rates(
    previous: NetworkCounters, current: NetworkCounters, elapsed: float
) -> dict[str, float]:
    if elapsed <= 0:
        return {"received_per_second": 0.0, "transmitted_per_second": 0.0}
    return {
        "received_per_second": max(0, current.received - previous.received) / elapsed,
        "transmitted_per_second": max(0, current.transmitted - previous.transmitted)
        / elapsed,
    }


def read_uptime(proc_root: Path | str = "/proc") -> float:
    return max(0.0, float(_read_text(Path(proc_root) / "uptime").split()[0]))


def read_loadavg(proc_root: Path | str = "/proc") -> tuple[float, float, float]:
    fields = _read_text(Path(proc_root) / "loadavg").split()
    return (float(fields[0]), float(fields[1]), float(fields[2]))


def read_battery(sys_root: Path | str = "/sys") -> dict[str, Any] | None:
    base = Path(sys_root) / "class" / "power_supply"
    try:
        supplies = sorted(base.iterdir())
    except OSError:
        return None
    for supply in supplies:
        try:
            supply_type = _read_text(supply / "type").strip()
        except OSError:
            continue
        if supply_type != "Battery":
            continue
        try:
            capacity = int(_read_text(supply / "capacity").strip())
        except (OSError, ValueError):
            continue
        try:
            status = _read_text(supply / "status").strip() or "Unknown"
        except OSError:
            status = "Unknown"
        return {
            "name": supply.name,
            "percent": max(0, min(100, capacity)),
            "status": status,
            "charging": status.lower() == "charging",
            "full": status.lower() == "full",
        }
    return None


def read_temperature(sys_root: Path | str = "/sys") -> dict[str, Any] | None:
    base = Path(sys_root) / "class" / "thermal"
    try:
        zones = sorted(base.glob("thermal_zone*"))
    except OSError:
        return None
    readings: list[tuple[str, float]] = []
    for zone in zones:
        try:
            name = _read_text(zone / "type").strip() or zone.name
            raw = float(_read_text(zone / "temp").strip())
        except (OSError, ValueError):
            continue
        celsius = raw / 1000.0 if abs(raw) > 1000 else raw
        if -50.0 <= celsius <= 150.0:
            readings.append((name, celsius))
    if not readings:
        return None
    preferred = next(
        (
            (name, value)
            for name, value in readings
            if any(token in name.lower() for token in ("cpu", "x86_pkg", "package"))
        ),
        readings[0],
    )
    return {
        "sensor": preferred[0],
        "celsius": round(preferred[1], 1),
        "all": {name: round(value, 1) for name, value in readings},
    }


def read_os_release(path: Path | str = "/etc/os-release") -> dict[str, str]:
    result: dict[str, str] = {}
    try:
        lines = _read_text(Path(path)).splitlines()
    except OSError:
        return result
    for line in lines:
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        try:
            parsed = shlex.split(value, posix=True)
            result[key] = parsed[0] if parsed else ""
        except ValueError:
            result[key] = value.strip('"')
    return result


def disk_usage(path: str = "/") -> dict[str, int | float | str]:
    usage = shutil.disk_usage(path)
    return {
        "path": path,
        "total": usage.total,
        "used": usage.used,
        "free": usage.free,
        "percent": round(usage.used * 100.0 / usage.total, 1) if usage.total else 0.0,
    }


def format_bytes(value: float) -> str:
    size = float(max(0, value))
    for unit in ("B", "KB", "MB", "GB", "TB", "PB"):
        if size < 1000.0 or unit == "PB":
            if unit == "B":
                return f"{int(size)} {unit}"
            return f"{size:.1f} {unit}"
        size /= 1000.0
    return f"{size:.1f} PB"


def format_rate(value: float) -> str:
    return f"{format_bytes(value)}/s"


def format_duration(seconds: float) -> str:
    remaining = max(0, int(seconds))
    days, remaining = divmod(remaining, 86400)
    hours, remaining = divmod(remaining, 3600)
    minutes, _seconds = divmod(remaining, 60)
    if days:
        return f"{days}d {hours}h"
    if hours:
        return f"{hours}h {minutes}m"
    return f"{minutes}m"


class StatsCollector:
    """Stateful collector for values that need two samples (CPU/network)."""

    def __init__(
        self,
        *,
        proc_root: Path | str = "/proc",
        sys_root: Path | str = "/sys",
        disk_path: str = "/",
        os_release_path: Path | str = "/etc/os-release",
    ):
        self.proc_root = Path(proc_root)
        self.sys_root = Path(sys_root)
        self.disk_path = disk_path
        self.os_release_path = Path(os_release_path)
        self._cpu: CpuTimes | None = None
        self._network: NetworkCounters | None = None
        self._sampled_at: float | None = None
        self._cores: list[CpuTimes] = []
        self._disks: DiskCounters | None = None
        self._processes: dict[int, tuple[str, int, int]] = {}
        self._process_previous: dict[int, tuple[str, int, int]] = {}
        self._process_total: int | None = None
        self._process_elapsed = 0
        self._process_sampled = -1e9

    def snapshot(self) -> dict[str, Any]:
        now = time.monotonic()
        cpu_times = read_cpu_times(self.proc_root)
        network = read_network(self.proc_root)
        try:
            cores = read_core_times(self.proc_root)
        except OSError:
            cores = []
        core_usage = [
            cpu_percent(before, after) for before, after in zip(self._cores, cores)
        ] if len(self._cores) == len(cores) else [0.0] * len(cores)
        try:
            disks = read_diskstats(self.proc_root, self.sys_root)
        except OSError:
            disks = DiskCounters(0, 0, 0, 0)
        disk_io = (
            disk_rates(self._disks, disks, now - self._sampled_at)
            if self._disks is not None and self._sampled_at is not None
            else {"read_per_second": 0.0, "write_per_second": 0.0, "busy": 0.0}
        )
        self._cores = cores
        self._disks = disks
        cpu_usage = (
            cpu_percent(self._cpu, cpu_times) if self._cpu is not None else 0.0
        )
        rates = (
            network_rates(self._network, network, now - self._sampled_at)
            if self._network is not None and self._sampled_at is not None
            else {"received_per_second": 0.0, "transmitted_per_second": 0.0}
        )
        self._cpu = cpu_times
        self._network = network
        self._sampled_at = now

        load = read_loadavg(self.proc_root)
        release = read_os_release(self.os_release_path)
        return {
            "timestamp": time.time(),
            "cpu": {
                "percent": cpu_usage,
                "cores": os.cpu_count() or 1,
                "load": load,
            },
            "memory": read_memory(self.proc_root),
            "disk": disk_usage(self.disk_path),
            "network": {
                "received": network.received,
                "transmitted": network.transmitted,
                **rates,
            },
            "battery": read_battery(self.sys_root),
            "temperature": read_temperature(self.sys_root),
            "uptime": read_uptime(self.proc_root),
            "cores": core_usage,
            "disk_io": {**disk_io, "disks": disks.disks},
            "system": {
                "hostname": platform.node(),
                "os": release.get("PRETTY_NAME", platform.platform()),
                "kernel": platform.release(),
            },
        }


    def processes(self, *, sort: str = "cpu", count: int = 5, group: bool = True) -> list[dict[str, Any]]:
        """Top processes since the previous sample.

        Samples are shared for a second, so several Top Processes widgets
        (for example CPU and memory) see the same measurement.
        """

        now = time.monotonic()
        if now - self._process_sampled >= 0.9:
            total = read_cpu_times(self.proc_root).total
            current = read_processes(self.proc_root)
            self._process_elapsed = total - self._process_total if self._process_total is not None else 0
            self._process_previous, self._processes = self._processes, current
            self._process_total, self._process_sampled = total, now
        return top_processes(self._process_previous, self._processes, self._process_elapsed,
                             sort=sort, count=count, group=group)


def snapshot_text(payload: dict[str, Any]) -> str:
    memory = payload["memory"]
    disk = payload["disk"]
    network = payload["network"]
    lines = [
        f"CPU: {payload['cpu']['percent']:.1f}% "
        f"(load {payload['cpu']['load'][0]:.2f}, {payload['cpu']['cores']} cores)",
        f"Memory: {memory['percent']:.1f}% "
        f"({format_bytes(memory['used'])} / {format_bytes(memory['total'])})",
        f"Disk {disk['path']}: {disk['percent']:.1f}% "
        f"({format_bytes(disk['free'])} free)",
        f"Network: down {format_rate(network['received_per_second'])}, "
        f"up {format_rate(network['transmitted_per_second'])}",
        f"Uptime: {format_duration(payload['uptime'])}",
    ]
    battery = payload.get("battery")
    if battery:
        lines.append(f"Battery: {battery['percent']}% ({battery['status']})")
    temperature = payload.get("temperature")
    if temperature:
        lines.append(
            f"Temperature: {temperature['celsius']:.1f}°C ({temperature['sensor']})"
        )
    return "\n".join(lines)

# -- Per-core CPU --------------------------------------------------------
def read_core_times(proc_root: Path | str = "/proc") -> list[CpuTimes]:
    cores = []
    for line in _read_text(Path(proc_root) / "stat").splitlines()[1:]:
        fields = line.split()
        if not fields or not fields[0].startswith("cpu") or not fields[0][3:].isdigit():
            if cores:
                break
            continue
        values = [max(0, int(value)) for value in fields[1:]]
        idle = values[3] + (values[4] if len(values) > 4 else 0)
        cores.append(CpuTimes(total=sum(values), idle=idle))
    return cores


# -- Disk activity -------------------------------------------------------
@dataclass(frozen=True)
class DiskCounters:
    read_bytes: int
    write_bytes: int
    busy_ms: int
    disks: int


def physical_disk(name: str, sys_root: Path | str = "/sys") -> bool:
    """Whole physical disks only: no partitions, loop, ram, zram, or dm devices."""

    if name.startswith(("loop", "ram", "zram", "dm-", "md", "sr", "fd")):
        return False
    block = Path(sys_root) / "block" / name
    return block.is_dir() and (block / "device").exists()


def read_diskstats(proc_root: Path | str = "/proc", sys_root: Path | str = "/sys") -> DiskCounters:
    read_bytes = write_bytes = busy = disks = 0
    for line in _read_text(Path(proc_root) / "diskstats").splitlines():
        fields = line.split()
        if len(fields) < 13 or not physical_disk(fields[2], sys_root):
            continue
        # Sectors are always 512 bytes in /proc/diskstats.
        read_bytes += int(fields[5]) * 512
        write_bytes += int(fields[9]) * 512
        busy = max(busy, int(fields[12]))
        disks += 1
    return DiskCounters(read_bytes, write_bytes, busy, disks)


def disk_rates(previous: DiskCounters, current: DiskCounters, elapsed: float) -> dict[str, float]:
    if elapsed <= 0:
        return {"read_per_second": 0.0, "write_per_second": 0.0, "busy": 0.0}
    return {
        "read_per_second": max(0, current.read_bytes - previous.read_bytes) / elapsed,
        "write_per_second": max(0, current.write_bytes - previous.write_bytes) / elapsed,
        "busy": max(0.0, min(1.0, (current.busy_ms - previous.busy_ms) / (elapsed * 1000))),
    }


# -- Top processes -------------------------------------------------------
PAGE_SIZE = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096


def read_processes(proc_root: Path | str = "/proc") -> dict[int, tuple[str, int, int]]:
    """Return {pid: (name, cpu_jiffies, rss_bytes)} for user-visible processes."""

    result: dict[int, tuple[str, int, int]] = {}
    root = Path(proc_root)
    try:
        entries = list(os.scandir(root))
    except OSError:
        return result
    for entry in entries:
        if not entry.name.isdigit():
            continue
        try:
            stat = (root / entry.name / "stat").read_text(encoding="utf-8", errors="replace")
            statm = (root / entry.name / "statm").read_text(encoding="utf-8")
        except OSError:
            continue  # the process exited or is not readable
        open_paren, close_paren = stat.find("("), stat.rfind(")")
        if open_paren < 0 or close_paren < 0:
            continue
        name = stat[open_paren + 1:close_paren]
        if len(name) == 15:  # the kernel truncates names; use the command instead
            try:
                command = (root / entry.name / "cmdline").read_bytes().split(b"\0", 1)[0]
                full = os.path.basename(command.decode("utf-8", "replace"))
                if full.startswith(name):
                    name = full
            except OSError:
                pass
        fields = stat[close_paren + 2:].split()
        try:
            jiffies = int(fields[11]) + int(fields[12])  # utime + stime
            rss = int(statm.split()[1]) * PAGE_SIZE
        except (IndexError, ValueError):
            continue
        if rss == 0:
            continue  # kernel threads
        result[int(entry.name)] = (name, jiffies, rss)
    return result


def top_processes(previous: dict[int, tuple[str, int, int]], current: dict[int, tuple[str, int, int]],
                  total_jiffies: int, *, sort: str = "cpu", count: int = 5,
                  group: bool = True) -> list[dict[str, Any]]:
    """CPU is a share of the whole machine (0-100), like the CPU widget."""

    rows: dict[Any, dict[str, Any]] = {}
    for pid, (name, jiffies, rss) in current.items():
        before = previous.get(pid)
        delta = jiffies - before[1] if before and before[0] == name else 0
        cpu = max(0.0, delta * 100.0 / total_jiffies) if total_jiffies > 0 else 0.0
        key = name if group else pid
        row = rows.setdefault(key, {"name": name, "cpu": 0.0, "memory": 0, "count": 0})
        row["cpu"] += cpu
        row["memory"] += rss
        row["count"] += 1
    ordered = sorted(rows.values(), key=lambda row: (row[sort], row["memory"]), reverse=True)
    return [{**row, "cpu": round(min(100.0, row["cpu"]), 1)} for row in ordered[:count]]


# -- GPU -----------------------------------------------------------------
GPU_VENDORS = {"0x8086": "Intel", "0x1002": "AMD", "0x10de": "NVIDIA"}


def _read_int(path: Path) -> int | None:
    try:
        return int(_read_text(path).strip())
    except (OSError, ValueError):
        return None


def read_gpu(sys_root: Path | str = "/sys") -> dict[str, Any] | None:
    """First GPU with usable sysfs counters (Intel i915/xe, AMD amdgpu).

    A runtime-suspended amdgpu card is not read, because reading its counters
    wakes it (hybrid laptops); it is reported as asleep if no other card has
    data.
    """

    base = Path(sys_root) / "class" / "drm"
    try:
        cards = sorted(path for path in base.iterdir()
                       if path.name.startswith("card") and path.name[4:].isdigit())
    except OSError:
        return None
    asleep = None
    for card in cards:
        device = card / "device"
        try:
            vendor_id = _read_text(device / "vendor").strip()
        except OSError:
            continue
        driver = os.path.basename(os.path.realpath(device / "driver"))
        gpu: dict[str, Any] = {
            "vendor": GPU_VENDORS.get(vendor_id, "GPU"),
            "driver": driver,
            "busy": None, "freq_mhz": None, "max_mhz": None,
            "vram_used": None, "vram_total": None, "temp": None,
        }
        if driver == "amdgpu":
            try:
                suspended = _read_text(device / "power" / "runtime_status").strip() == "suspended"
            except OSError:
                suspended = False
            if suspended:
                asleep = asleep or {**gpu, "asleep": True}
                continue
        busy = _read_int(device / "gpu_busy_percent")  # amdgpu
        if busy is not None:
            gpu["busy"] = max(0, min(100, busy)) / 100.0
        gpu["vram_used"] = _read_int(device / "mem_info_vram_used")
        gpu["vram_total"] = _read_int(device / "mem_info_vram_total")
        # An idle Intel GPU reports an "actual" frequency of 0; use "current" then.
        current = _read_int(card / "gt_act_freq_mhz") or _read_int(card / "gt_cur_freq_mhz")
        maximum = _read_int(card / "gt_max_freq_mhz") or _read_int(card / "gt_RP0_freq_mhz")
        if current is None:  # Intel xe driver
            freq = device / "tile0" / "gt0" / "freq0"
            current = _read_int(freq / "act_freq")
            if current is None:
                current = _read_int(freq / "cur_freq")
            maximum = _read_int(freq / "max_freq")
        gpu["freq_mhz"], gpu["max_mhz"] = current, maximum
        try:
            for hwmon in sorted((device / "hwmon").iterdir()):
                value = _read_int(hwmon / "temp1_input")
                if value is not None:
                    gpu["temp"] = value / 1000.0
                    break
        except OSError:
            pass
        if gpu["busy"] is not None or gpu["freq_mhz"] is not None:
            return gpu
    return asleep


def parse_nvidia_smi(stdout: str) -> dict[str, Any] | None:
    """Parse ``nvidia-smi --query-gpu=name,utilization.gpu,memory.used,
    memory.total,temperature.gpu --format=csv,noheader,nounits``."""

    line = stdout.strip().splitlines()[0] if stdout.strip() else ""
    parts = [part.strip() for part in line.split(",")]
    if len(parts) < 5:
        return None
    try:
        return {
            "vendor": "NVIDIA", "driver": "nvidia", "name": parts[0],
            "busy": max(0.0, min(100.0, float(parts[1]))) / 100.0,
            "vram_used": int(float(parts[2]) * 1024 * 1024),
            "vram_total": int(float(parts[3]) * 1024 * 1024),
            "temp": float(parts[4]),
            "freq_mhz": None, "max_mhz": None,
        }
    except ValueError:
        return None


# -- Network performance -------------------------------------------------
def default_gateway(proc_root: Path | str = "/proc") -> str | None:
    """IPv4 default gateway from the lowest-metric default route."""

    best: tuple[int, str] | None = None
    try:
        lines = _read_text(Path(proc_root) / "net" / "route").splitlines()[1:]
    except OSError:
        return None
    for line in lines:
        fields = line.split()
        if len(fields) < 8 or fields[1] != "00000000":
            continue
        try:
            raw = int(fields[2], 16)
            metric = int(fields[6])
        except ValueError:
            continue
        if raw == 0:
            continue  # device route (for example, some VPNs): no router to ping
        address = ".".join(str((raw >> shift) & 0xFF) for shift in (0, 8, 16, 24))
        if best is None or metric < best[0]:
            best = (metric, address)
    return best[1] if best else None


def parse_ping(stdout: str) -> float | None:
    """Round-trip time in ms from one iputils ``ping`` reply, else None."""

    marker = "time="
    for line in stdout.splitlines():
        index = line.find(marker)
        if index >= 0:
            value = line[index + len(marker):].split()[0].replace("ms", "")
            try:
                return float(value)
            except ValueError:
                return None
    return None


def latency_summary(samples: list[float | None]) -> dict[str, Any]:
    """Latency statistics over a window; ``None`` samples are lost packets."""

    replies = [sample for sample in samples if sample is not None]
    lost = len(samples) - len(replies)
    jitter = (
        sum(abs(b - a) for a, b in zip(replies, replies[1:])) / (len(replies) - 1)
        if len(replies) > 1 else 0.0
    )
    average = sum(replies) / len(replies) if replies else None
    loss = lost / len(samples) if samples else 0.0
    if not samples:
        quality = "Measuring"
    elif average is None or loss >= 0.20:
        quality = "Offline" if not replies else "Poor"
    elif loss >= 0.05 or average >= 150 or jitter >= 40:
        quality = "Poor"
    elif loss > 0 or average >= 60 or jitter >= 15:
        quality = "Fair"
    elif average >= 25 or jitter >= 5:
        quality = "Good"
    else:
        quality = "Excellent"
    return {
        "last": samples[-1] if samples else None,
        "average": average,
        "jitter": jitter,
        "loss": loss,
        "quality": quality,
        "samples": list(samples),
    }


# -- Updates -------------------------------------------------------------
def parse_dnf_updates(stdout: str) -> int | None:
    """Count packages from ``dnf5 --cacheonly check-update --json``."""

    import json

    try:
        data = json.loads(stdout or "{}")
    except ValueError:
        return None
    entries = data if isinstance(data, list) else (data.get("upgrades") or [] if isinstance(data, dict) else None)
    if not isinstance(entries, list):
        return None
    return len({entry.get("name") for entry in entries if isinstance(entry, dict) and entry.get("name")})


def parse_apt_updates(stdout: str) -> int:
    """Count packages from ``apt list --upgradable`` (reads local lists only)."""

    return len({line.split("/", 1)[0] for line in stdout.splitlines()
                if "[upgradable from:" in line})


def parse_pacman_updates(stdout: str) -> int:
    """Count packages from ``pacman -Qu`` (reads the local sync database only)."""

    return len({line.split()[0] for line in stdout.splitlines() if "->" in line})


def parse_flatpak_updates(stdout: str) -> int:
    return len({line.strip() for line in stdout.splitlines() if line.strip()})
