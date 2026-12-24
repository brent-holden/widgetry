// How hard the desktop works: a pure policy from what the session is doing
// (shell/power.js watches battery, idle and fullscreen and calls pace()).
//
// paused: no ticks at all (nothing visible would change).
// factor: multiplies refresh intervals and the statistics sample period.

export const BATTERY_FACTOR = 3;
// Cards whose whole point is the current time keep their pace on battery.
export const TIME_CRITICAL = new Set(['clock', 'world_clock', 'pomodoro', 'template', 'next_meeting']);

export function pace({enabled = true, onBattery = false, idle = false, covered = false} = {}) {
    if (!enabled)
        return {paused: false, factor: 1};
    if (idle || covered)
        return {paused: true, factor: 1};
    return {paused: false, factor: onBattery ? BATTERY_FACTOR : 1};
}

// A widget's effective refresh interval in seconds under `factor`.
export function effectiveRefresh(widget, factor) {
    return TIME_CRITICAL.has(widget.type) ? widget.refresh : widget.refresh * factor;
}

// True when every monitor that shows a card is covered by a fullscreen window.
export function allCovered(cardMonitors, fullscreenMonitors) {
    if (!cardMonitors.size)
        return false;
    for (const monitor of cardMonitors) {
        if (!fullscreenMonitors.has(monitor))
            return false;
    }
    return true;
}
