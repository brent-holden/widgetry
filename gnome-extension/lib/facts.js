// Daily Discovery facts. Keep in step with widgetry/facts.py: the editor's
// preview and the desktop must show the same fact on the same day.

export const FACTS = {
    fedora: [
        'Fedora names its releases with numbers, while each branched development tree has a codename.',
        'Fedora Workstation uses GNOME as its default desktop experience.',
        'DNF5 is Fedora\'s next-generation package manager.',
        'Fedora Atomic Desktops use image-based updates and rollbacks.',
        'Fedora\'s Anaconda installer can perform both graphical and text installs.',
        'The Fedora project values Freedom, Friends, Features, and First.',
        'Fedora Kinoite combines KDE Plasma with an atomic Fedora base.',
        'Fedora Silverblue keeps the base system immutable and apps mostly in Flatpak.',
    ],
    linux: [
        'Linux exposes many live system counters through the /proc virtual filesystem.',
        'Wayland applications cannot globally position their own windows; compositors decide placement.',
        'The kernel\'s load average includes runnable tasks and tasks in uninterruptible sleep.',
        'Linux memory marked as cache or buffers can usually be reclaimed for applications.',
        'Symbolic links are small filesystem entries that point to another path.',
        'The Tux penguin has represented Linux since the mid-1990s.',
        'A process can keep running from an open file even after its directory entry is removed.',
        'The ext4 filesystem uses extents to describe contiguous runs of blocks.',
        'Linux supports control groups, commonly called cgroups, for resource management.',
        'Each network interface has its own queues, addresses, routes, and statistics.',
    ],
};

// Days from 0001-01-01, like Python's date.toordinal() (1970-01-01 is 719163).
function ordinal(date) {
    return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000) + 719163;
}

// One fact per local day, rotating through the chosen category.
export function dailyFact(category, now = new Date()) {
    let choices;
    if (category === 'fedora')
        choices = FACTS.fedora;
    else if (category === 'linux')
        choices = FACTS.linux;
    else
        choices = FACTS.fedora.concat(FACTS.linux);
    return choices[ordinal(now) % choices.length];
}
