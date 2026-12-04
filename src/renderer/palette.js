// Keyboard-first command palette: a filtered list of actions.

/**
 * @typedef {object} Command
 * @property {string} label
 * @property {string} [hint]     Right-aligned secondary text.
 * @property {string} [group]
 * @property {() => void} run
 */

export class Palette {
  /** @type {Command[]} */
  #all = [];
  /** @type {Command[]} */
  #shown = [];
  #active = 0;
  /** @type {() => Command[]} */
  #source;
  /** @type {() => void} */
  #onClose;
  /** @type {((query: string) => Command | undefined) | undefined} */
  #custom;
  #placeholder = '';

  /**
   * @param {() => Command[]} source  Called each time the palette opens.
   * @param {() => void} onClose
   */
  constructor(source, onClose) {
    this.#source = source;
    this.#onClose = onClose;
    this.scrim = /** @type {HTMLElement} */ (document.getElementById('palette'));
    this.input = /** @type {HTMLInputElement} */ (document.getElementById('palette-input'));
    this.list = /** @type {HTMLElement} */ (document.getElementById('palette-list'));
    this.#placeholder = this.input.placeholder;

    this.input.addEventListener('input', () => this.#filter());
    this.input.addEventListener('keydown', (event) => this.#key(event));
    this.scrim.addEventListener('mousedown', (event) => {
      if (event.target === this.scrim) this.close();
    });
    this.list.addEventListener('click', (event) => {
      const item = /** @type {HTMLElement} */ (event.target).closest('li');
      if (item?.dataset.index) this.#run(Number(item.dataset.index));
    });
  }

  get isOpen() {
    return !this.scrim.hidden;
  }

  /**
   * @param {string} [query]
   * @param {{ source?: () => Command[], placeholder?: string, custom?: (query: string) => Command | undefined }} [mode]
   *   A picker instead of the commands: its own list, prompt, and an entry for typed text.
   */
  open(query = '', mode = {}) {
    this.#all = (mode.source ?? this.#source)();
    this.#custom = mode.custom;
    this.input.placeholder = mode.placeholder ?? this.#placeholder;
    this.scrim.hidden = false;
    this.input.value = query;
    this.#filter();
    this.input.focus();
  }

  close() {
    if (this.scrim.hidden) return;
    this.scrim.hidden = true;
    this.#onClose();
  }

  #filter() {
    const query = this.input.value.trim().toLowerCase();
    this.#shown = query
      ? this.#all
        .map((command) => ({ command, score: score(`${command.group ?? ''} ${command.label}`.toLowerCase(), query) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((entry) => entry.command)
      : this.#all.filter((command) => command.group !== 'Skill');
    const typed = query && this.#custom?.(this.input.value.trim());
    if (typed) this.#shown.push(typed);
    this.#active = 0;
    this.#render();
  }

  #render() {
    this.list.replaceChildren(...this.#shown.slice(0, 60).map((command, index) => {
      const item = document.createElement('li');
      item.dataset.index = String(index);
      item.setAttribute('role', 'option');
      item.classList.toggle('is-active', index === this.#active);
      const group = command.group ? `<span class="pal-group">${escapeHtml(command.group)}</span>` : '';
      const hint = command.hint ? `<span class="pal-hint">${escapeHtml(command.hint)}</span>` : '';
      item.innerHTML = `${group}<span class="pal-label">${escapeHtml(command.label)}</span>${hint}`;
      return item;
    }));
    if (this.#shown.length === 0) {
      const none = document.createElement('li');
      none.className = 'pal-none';
      none.textContent = 'Nothing matches. Try another word.';
      this.list.append(none);
    }
  }

  /** @param {KeyboardEvent} event */
  #key(event) {
    const count = Math.min(this.#shown.length, 60);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (count === 0) return;
      this.#active = (this.#active + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
      this.#render();
      this.list.children[this.#active]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.#run(this.#active);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
    }
  }

  /** @param {number} index */
  #run(index) {
    const command = this.#shown[index];
    if (!command) return;
    this.close();
    command.run();
  }
}

/**
 * Subsequence match: every query character in order. Rewards contiguous runs
 * and matches at word starts; 0 means no match.
 * @param {string} text
 * @param {string} query
 */
function score(text, query) {
  let total = 0;
  let run = 0;
  let from = 0;
  for (const char of query) {
    if (char === ' ') continue;
    const at = text.indexOf(char, from);
    if (at < 0) return 0;
    run = at === from ? run + 1 : 1;
    total += run * 2 + (at === 0 || /[\s:/\-·]/.test(text[at - 1]) ? 3 : 0);
    from = at + 1;
  }
  return total + (text.includes(query) ? 20 : 0);
}

/** @param {string} text */
export function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
