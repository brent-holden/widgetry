// Accessibility helpers for the desktop cards, kept free of toolkit imports:
// what a screen reader announces for a card and for each clickable part,
// how keyboard focus moves between them, and the high-contrast palette.

const MEDIA_LABELS = {previous: 'Previous track', playpause: 'Play or pause', next: 'Next track'};
const MAX_ROWS_SPOKEN = 5;

const text = value => (typeof value === 'string' || typeof value === 'number') && String(value).trim()
    ? String(value).trim() : null;

function rowText(row) {
    if (!row || typeof row !== 'object')
        return null;
    const parts = [row.label, row.value, row.detail].map(text).filter(Boolean);
    return parts.length ? parts.join(', ') : null;
}

// One sentence-ish description of a card's content.
export function cardDescription(model) {
    if (!model)
        return '';
    const parts = [model.title, model.value, model.headline, model.headlineDetail,
        model.phase, model.primary, model.secondary, model.caption].map(text).filter(Boolean);
    const rows = (model.rows || []).map(rowText).filter(Boolean);
    parts.push(...rows.slice(0, MAX_ROWS_SPOKEN));
    if (rows.length > MAX_ROWS_SPOKEN)
        parts.push(`and ${rows.length - MAX_ROWS_SPOKEN} more`);
    if (!rows.length && text(model.empty))
        parts.push(text(model.empty));
    if (model.stale)
        parts.push('out of date');
    return parts.join('. ');
}

// A whole-card keyboard target for a rotating stack. The rect is real (not
// just an action) so the focus ring in shell/desktop.js has finite geometry.
export function stackTarget(width, height) {
    return {x: 0, y: 0, width, height, action: {kind: 'stack'}};
}

// What activating a target (lib/cards.js actionTargets) does, in words.
export function targetLabel(model, target) {
    const title = text(model?.title) ?? 'card';
    const action = target?.action ?? {};
    switch (action.kind) {
    case 'stack':
        return 'Show next widget in stack';
    case 'refresh':
        return `Refresh ${title}`;
    case 'media':
        return MEDIA_LABELS[action.id] ?? title;
    case 'button': {
        const button = (model.buttons || []).find(item => item.id === action.id);
        if (button)
            return text(button.label) ?? title;
        const row = (model.rows || []).find(item => item.action === action.id);
        return row ? `Copy ${rowText(row)}` : title;
    }
    case 'link': {
        const row = (model.rows || []).find(item => item.link === action.uri);
        return row ? `Open ${rowText(row)}` : `Open ${title}`;
    }
    default:
        return title;
    }
}

// Moves keyboard focus `step` (+1 or -1) through the targets of every card.
// cards: [{id, count}] in reading order; current: {id, index} or null.
// Returns the new {id, index}, wrapping around, or null when nothing is
// focusable.
export function stepFocus(cards, current, step) {
    const flat = [];
    for (const card of cards) {
        for (let index = 0; index < card.count; index++)
            flat.push({id: card.id, index});
    }
    if (!flat.length)
        return null;
    const at = current ? flat.findIndex(item => item.id === current.id && item.index === current.index) : -1;
    if (at < 0)
        return step < 0 ? flat[flat.length - 1] : flat[0];
    return flat[(at + step + flat.length) % flat.length];
}

// Reading order for cards: by monitor, then top to bottom, then left to right.
export function readingOrder(a, b) {
    return a.monitor - b.monitor || a.y - b.y || a.x - b.x;
}

// High contrast: opaque cards, full-strength text, clear borders, no blur.
export function highContrast(colors) {
    const dark = colors.name !== 'light';
    const ink = dark ? [1, 1, 1] : [0, 0, 0];
    const paper = dark ? [0, 0, 0] : [1, 1, 1];
    return {
        ...colors,
        highContrast: true,
        bg: [...paper, 1],
        bgTop: [...paper, 1],
        border: [...ink, 0.9],
        fg: [...ink, 1],
        dim: [...ink, 0.88],
        track: [...ink, 0.3],
        shadow: 0,
        textShadow: false,
        tint: null,
        tintTop: null,
    };
}
