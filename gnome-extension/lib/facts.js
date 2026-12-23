// Daily Discovery facts (mirrors widgetry/facts.py).

export const FACTS = {
    fedora: [
        'Fedora names its releases with numbers, while each branched development tree has a codename.',
        'Fedora Workstation uses GNOME as its default desktop experience.',
        'DNF5 is Fedora\'s next-generation package manager.',
        'Fedora Atomic Desktops use image-based updates and rollbacks.',
        'Fedora Kinoite combines KDE Plasma with an atomic Fedora base.',
        'Fedora Silverblue keeps the base system immutable and apps mostly in Flatpak.',
    ],
    linux: [
        'Linux exposes many live system counters through the /proc virtual filesystem.',
        'Wayland applications cannot globally position their own windows; compositors decide placement.',
        'The kernel\'s load average includes runnable tasks and tasks in uninterruptible sleep.',
        'Linux memory marked as cache or buffers can usually be reclaimed for applications.',
        'The Tux penguin has represented Linux since the mid-1990s.',
        'Linux supports control groups, commonly called cgroups, for resource management.',
        'Each network interface has its own queues, addresses, routes, and statistics.',
    ],
};

// One fact per local day, rotating through the chosen category.
export function dailyFact(category, now = new Date()) {
    let choices;
    if (category === 'fedora')
        choices = FACTS.fedora;
    else if (category === 'linux')
        choices = FACTS.linux;
    else
        choices = FACTS.fedora.concat(FACTS.linux);
    const day = Math.floor(now.getTime() / 86400000);
    return choices[day % choices.length];
}
