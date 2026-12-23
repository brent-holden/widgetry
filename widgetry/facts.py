"""Small offline facts for the Daily Discovery widget."""

from __future__ import annotations

from datetime import date

FACTS: dict[str, tuple[str, ...]] = {
    "fedora": (
        "Fedora names its releases with numbers, while each branched development tree has a codename.",
        "Fedora Workstation uses GNOME as its default desktop experience.",
        "DNF5 is Fedora's next-generation package manager.",
        "Fedora Atomic Desktops use image-based updates and rollbacks.",
        "Fedora's Anaconda installer can perform both graphical and text installs.",
        "The Fedora project values Freedom, Friends, Features, and First.",
        "Fedora Kinoite combines KDE Plasma with an atomic Fedora base.",
        "Fedora Silverblue keeps the base system immutable and apps mostly in Flatpak.",
    ),
    "linux": (
        "Linux exposes many live system counters through the /proc virtual filesystem.",
        "Wayland applications cannot globally position their own windows; compositors decide placement.",
        "The kernel's load average includes runnable tasks and tasks in uninterruptible sleep.",
        "Linux memory marked as cache or buffers can usually be reclaimed for applications.",
        "Symbolic links are small filesystem entries that point to another path.",
        "The Tux penguin has represented Linux since the mid-1990s.",
        "A process can keep running from an open file even after its directory entry is removed.",
        "The ext4 filesystem uses extents to describe contiguous runs of blocks.",
        "Linux supports control groups, commonly called cgroups, for resource management.",
        "Each network interface has its own queues, addresses, routes, and statistics.",
    ),
}


def daily_fact(category: str = "mixed", today: date | None = None) -> str:
    if category == "fedora":
        choices = FACTS["fedora"]
    elif category == "linux":
        choices = FACTS["linux"]
    else:
        choices = FACTS["fedora"] + FACTS["linux"]
    day = today or date.today()
    return choices[day.toordinal() % len(choices)]