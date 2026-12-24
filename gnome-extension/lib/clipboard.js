// Clipboard history for the Clipboard History widget (desktop only).
//
// Text is kept in memory and never written anywhere; it is gone when the
// extension is disabled. Clipboard owners that mark their content secret
// (password managers use x-kde-passwordManagerHint) are skipped. The Shell's
// clipboard objects are passed in, so this module loads outside GNOME Shell
// too (tests, and the preferences, which never use it).

export const MAX_ITEMS = 20;
export const MAX_TEXT = 2000;
const SECRET_HINTS = ['x-kde-passwordManagerHint'];

export class ClipboardHistory {
    // clipboard: {getText(callback(text)), setText(text), mimeTypes() -> string[]}
    // watch(callback) starts change notifications and returns a function
    // that stops them. onChange() runs when the history changes.
    constructor({clipboard, watch, onChange = () => {}, now = () => Date.now() / 1000}) {
        this._clipboard = clipboard;
        this._watch = watch;
        this._onChange = onChange;
        this._now = now;
        this._items = [];
        this._stop = null;
        this._ignore = null; // text we put on the clipboard ourselves
    }

    // Listens only while a clipboard card is on the desktop.
    setActive(active) {
        if (active && !this._stop) {
            this._stop = this._watch(() => this._changed());
            this._changed();
        } else if (!active && this._stop) {
            this._stop();
            this._stop = null;
            this._items = [];
        }
    }

    _changed() {
        let types = [];
        try {
            types = this._clipboard.mimeTypes() ?? [];
        } catch (_error) {
            types = [];
        }
        if (types.some(type => SECRET_HINTS.includes(type)))
            return;
        this._clipboard.getText(text => {
            if (!this._stop || typeof text !== 'string' || !text.trim())
                return;
            if (text === this._ignore) {
                this._ignore = null;
                return;
            }
            this.add(text);
        });
    }

    add(text) {
        const clipped = [...text].length > MAX_TEXT ? [...text].slice(0, MAX_TEXT).join('') : text;
        this._items = [{text: clipped, at: this._now()},
            ...this._items.filter(item => item.text !== clipped)].slice(0, MAX_ITEMS);
        this._onChange?.();
    }

    data() {
        return this._stop ? {items: this._items} : null;
    }

    // Puts entry `index` back on the clipboard and moves it to the top.
    copy(index) {
        const item = this._items[index];
        if (!item)
            return false;
        this._ignore = item.text;
        this._clipboard.setText(item.text);
        this._items = [{text: item.text, at: this._now()},
            ...this._items.filter((_item, other) => other !== index)];
        this._onChange?.();
        return true;
    }

    clear() {
        this._items = [];
        this._onChange?.();
    }

    destroy() {
        this.setActive(false);
        this._onChange = null;
    }
}
