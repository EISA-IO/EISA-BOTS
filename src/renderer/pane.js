// One terminal pane: header, xterm instance, exit overlay.
//
// A pane outlives its process: when the agent exits the pane stays put with
// an overlay, and Enter starts the same agent again in the same spot.

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebglAddon } from '@xterm/addon-webgl';

/** @typedef {import('./bridge.js').AgentInfo} AgentInfo */
/** @typedef {import('./bridge.js').SpawnRequest} SpawnRequest */
/** @typedef {'starting' | 'busy' | 'idle' | 'attention' | 'exited'} PaneStatus */

const BUSY_WINDOW_MS = 1200;
// A burst of output shorter than this is a prompt redraw, not finished work.
const WORK_MIN_MS = 2500;

const THEME = {
  background: '#0f1216',
  foreground: '#d7dde5',
  cursor: '#7ee0c3',
  cursorAccent: '#0f1216',
  selectionBackground: '#2d4a5a',
  black: '#1b1f25', brightBlack: '#5c6673',
  red: '#f2777a', brightRed: '#ff9b9d',
  green: '#7fd99a', brightGreen: '#a6efbc',
  yellow: '#f0c674', brightYellow: '#ffdb94',
  blue: '#76a9f5', brightBlue: '#9cc3ff',
  magenta: '#d79ad8', brightMagenta: '#ecb8ec',
  cyan: '#6fd6d2', brightCyan: '#96ece8',
  white: '#c6ccd4', brightWhite: '#f4f7fa',
};

/**
 * @typedef {object} PaneHooks
 * @property {(pane: Pane) => void} focus
 * @property {(pane: Pane) => void} close
 * @property {(pane: Pane) => void} restart
 * @property {(pane: Pane, action: string) => void} action
 * @property {(pane: Pane, data: string) => void} input
 * @property {(pane: Pane) => void} changed  Status or title changed.
 */

/**
 * The agent's logo when it has one, otherwise its glyph letter.
 * @param {HTMLElement} el
 * @param {AgentInfo} agent
 */
export function setGlyph(el, agent) {
  el.classList.toggle('has-icon', Boolean(agent.icon));
  if (!agent.icon) {
    el.textContent = agent.glyph;
    return;
  }
  const img = document.createElement('img');
  img.src = agent.icon;
  img.alt = '';
  el.replaceChildren(img);
}

/** What the small labels in a terminal's header mean. */
const BADGE_TITLES = /** @type {Record<string, string>} */ ({
  local: 'Runs on a local model: no RTK, Caveman or Headroom',
  rtk: 'RTK: shortens command output',
  cave: 'Caveman: short replies',
  hdrm: 'Headroom: shortens what Codex sends to its model',
});
/** What the coloured dot in a terminal's header means. */
const STATUS_TITLES = /** @type {Record<string, string>} */ ({
  starting: 'Starting', busy: 'Working', idle: 'Idle: waiting for you', attention: 'Has new output since you last looked', exited: 'Stopped',
});

export class Pane {
  /** @type {number | undefined} */
  ptyId;
  /** @type {PaneStatus} */
  status = 'starting';
  /** Title the agent sets via OSC escape codes. */
  title = '';
  /** Title the user typed; wins over the agent's when set. */
  customTitle = '';
  folder = '';
  headroom = false;
  lastOutput = 0;
  busySince = 0;
  focused = false;
  #cols = 0;
  #rows = 0;
  #replaying = false;
  /** @type {number | undefined} */
  #fitTimer;
  #resizeObserver = new ResizeObserver(() => this.scheduleFit());

  /**
   * @param {number} id
   * @param {AgentInfo} agent
   * @param {PaneHooks} hooks
   * @param {boolean} webgl  Use the WebGL renderer (GPU mode only).
   */
  constructor(id, agent, hooks, webgl) {
    this.id = id;
    this.agent = agent;
    /** @type {SpawnRequest} What to start (again) in this pane. */
    this.launch = { agent: agent.id };
    this.hooks = hooks;
    this.el = document.createElement('section');
    this.el.className = 'pane';
    this.el.dataset.agent = agent.id;
    this.el.innerHTML = `
      <header class="pane-head" draggable="true">
        <span class="pane-index"></span>
        <span class="pane-dot"></span>
        <span class="pane-glyph"></span>
        <span class="pane-title" title="Double-click to rename (Ctrl+Shift+R)"></span>
        <span class="pane-badges"></span>
        <span class="pane-tools">
          <button data-act="split-right" title="New terminal of the same kind to the right. For another kind, drag its button from the top bar onto an edge.">
            <svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M8 2.5v11"/></svg></button>
          <button data-act="split-down" title="New terminal of the same kind below">
            <svg viewBox="0 0 16 16"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M1.5 8h13"/></svg></button>
          <button data-act="zoom" title="Zoom (Ctrl+Shift+Enter)">
            <svg viewBox="0 0 16 16"><path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"/></svg></button>
          <button data-act="close" title="Close (Ctrl+Shift+W)">
            <svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>
        </span>
      </header>
      <div class="pane-body"></div>
      <div class="pane-exit" hidden>
        <p class="pane-exit-msg"></p>
        <p><kbd>Enter</kbd> start it again <span class="sep"></span> <kbd>Esc</kbd> close this terminal</p>
      </div>`;
    /** @type {HTMLElement} */
    this.body = this.#q('.pane-body');
    setGlyph(this.#q('.pane-glyph'), agent);
    this.#q('.pane-head').addEventListener('click', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      if (target.closest('input')) return; // the rename box keeps focus
      const button = target.closest('button');
      if (button?.dataset.act) hooks.action(this, button.dataset.act);
      else hooks.focus(this);
    });
    this.#q('.pane-head').addEventListener('dblclick', (event) => {
      const target = /** @type {HTMLElement} */ (event.target);
      if (target.closest('.pane-title')) this.rename();
      else if (!target.closest('button, input')) hooks.action(this, 'zoom');
    });

    this.term = new Terminal({
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.12,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 3000,
      allowTransparency: false,
      drawBoldTextInBrightColors: false,
      theme: THEME,
      windowsPty: { backend: 'conpty' },
    });
    this.fit = new FitAddon();
    this.term.loadAddon(this.fit);
    this.term.open(this.body);
    if (webgl) this.#loadWebgl();

    this.term.onData((data) => {
      if (!this.#replaying) hooks.input(this, data);
    });
    this.term.onTitleChange((title) => {
      this.title = title.trim();
      this.#renderTitle();
      hooks.changed(this);
    });
    this.term.onBell(() => {
      if (!this.focused) this.setStatus('attention');
    });
    this.term.attachCustomKeyEventHandler((event) => this.#keyFilter(event));
    this.term.textarea?.addEventListener('focus', () => hooks.focus(this));
    // The exit notice covers the terminal; a click on it must still focus the
    // pane, or Enter / Esc go to whichever pane had focus before.
    this.#q('.pane-exit').addEventListener('mousedown', (event) => {
      event.preventDefault();
      hooks.focus(this);
      this.term.focus();
    });
    this.body.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      void this.#copyOrPaste();
    });
    this.body.addEventListener('dragover', (event) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
    });
    this.body.addEventListener('drop', (event) => this.#dropFiles(event));
    this.#resizeObserver.observe(this.body);
  }

  /** WebGL is far faster than the DOM renderer; fall back if the GPU says no. */
  #loadWebgl() {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      this.term.loadAddon(webgl);
    } catch {
      // DOM renderer stays active.
    }
  }

  /** @param {{ id: number, folder: string, headroom: boolean }} spawned */
  attach(spawned) {
    this.ptyId = spawned.id;
    this.folder = spawned.folder;
    this.headroom = spawned.headroom;
    this.#q('.pane-exit').hidden = true;
    this.el.classList.remove('is-exited');
    this.setStatus('idle');
    this.#renderTitle();
    // The PTY was created with an estimated size; push the real one.
    this.#cols = 0;
    this.fitNow();
  }

  /** @param {string} data @param {() => void} done */
  write(data, done) {
    const now = performance.now();
    if (this.status !== 'busy') this.busySince = now;
    this.lastOutput = now;
    if (this.status === 'idle' || this.status === 'starting') this.setStatus('busy');
    this.term.write(data, done);
  }

  /**
   * Redraws output the terminal printed before this window existed (after a
   * renderer crash). That output holds queries such as "what terminal are
   * you" that xterm answers by itself; replies to old questions must not
   * reach the program as typed input, so input is muted until it is parsed.
   * @param {string} data
   */
  replay(data) {
    if (!data) return;
    this.#replaying = true;
    this.term.write(data, () => { this.#replaying = false; });
  }

  /** @param {number} code @param {string} [reason] Why it never started, shown instead of the exit code. */
  exited(code, reason) {
    this.ptyId = undefined;
    this.setStatus('exited');
    this.el.classList.add('is-exited');
    this.#q('.pane-exit-msg').textContent = reason ?? `${this.agent.label} stopped${code ? ` (error code ${code})` : ''}.`;
    this.#q('.pane-exit').hidden = false;
  }

  /** Called on a timer by the app: busy panes that went quiet become idle. */
  tick() {
    if (this.status !== 'busy' || performance.now() - this.lastOutput < BUSY_WINDOW_MS) return;
    const worked = this.lastOutput - this.busySince > WORK_MIN_MS;
    this.setStatus(worked && !this.focused ? 'attention' : 'idle');
  }

  /** @param {PaneStatus} status */
  setStatus(status) {
    if (this.status === status) return;
    if (this.status === 'exited' && status !== 'idle') return;
    this.status = status;
    this.el.dataset.status = status;
    this.#q('.pane-dot').title = STATUS_TITLES[status] ?? status;
    this.hooks.changed(this);
  }

  /** @param {boolean} focused */
  setFocused(focused) {
    this.focused = focused;
    this.el.classList.toggle('is-focused', focused);
    if (focused) {
      if (this.status === 'attention') this.setStatus('idle');
      this.term.focus();
    }
  }

  /** @param {number} index 1-based position, shown for Alt+N. */
  setIndex(index) {
    this.#q('.pane-index').textContent = String(index);
  }

  /** The name shown in the header, palette and minimap. */
  get displayTitle() {
    if (this.customTitle) return this.customTitle;
    // Shells title themselves with their exe path; that says nothing useful.
    return this.title && !/\\|\.exe$/i.test(this.title) ? this.title : this.agent.label;
  }

  /** Swaps the header title for an inline editor. Empty input restores the automatic title. */
  rename() {
    const label = this.#q('.pane-title');
    if (label.hidden) return;
    const input = document.createElement('input');
    input.className = 'pane-rename';
    input.value = this.customTitle || this.displayTitle;
    input.maxLength = 60;
    input.spellcheck = false;
    label.hidden = true;
    label.after(input);
    input.select();
    input.focus();
    let done = false;
    const finish = (/** @type {boolean} */ save) => {
      if (done) return;
      done = true;
      if (save) this.customTitle = input.value.trim();
      input.remove();
      label.hidden = false;
      this.#renderTitle();
      this.hooks.changed(this);
      this.term.focus();
    };
    input.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') finish(true);
      if (event.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  }

  /** @param {string[]} badges */
  setBadges(badges) {
    this.#q('.pane-badges').innerHTML = badges.map((b) => `<span class="badge" title="${BADGE_TITLES[b] ?? 'Model this terminal runs on'}">${b}</span>`).join('');
  }

  /** Coalesces resize storms (gutter drags) into at most one fit per 40 ms. */
  scheduleFit() {
    if (this.#fitTimer !== undefined) return;
    this.#fitTimer = window.setTimeout(() => {
      this.#fitTimer = undefined;
      this.fitNow();
    }, 40);
  }

  fitNow() {
    if (this.body.clientWidth < 20 || this.body.clientHeight < 20) return;
    const size = this.fit.proposeDimensions();
    if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return;
    const cols = Math.max(size.cols, 10);
    const rows = Math.max(size.rows, 3);
    if (cols === this.#cols && rows === this.#rows) return;
    this.#cols = cols;
    this.#rows = rows;
    this.term.resize(cols, rows);
    if (this.ptyId !== undefined) window.hydra.resize(this.ptyId, cols, rows);
  }

  /** Best guess at the grid size before the pane has been laid out. */
  estimateSize() {
    const size = this.fit.proposeDimensions();
    return { cols: size?.cols || 100, rows: size?.rows || 30 };
  }

  /** @param {string} text */
  paste(text) {
    // A pasted "end of paste" marker would close bracketed paste early and the
    // rest of the clipboard would arrive as typed keys.
    this.term.paste(text.replace(/\x1b\[20[01]~/g, ''));
  }

  dispose() {
    window.clearTimeout(this.#fitTimer);
    this.#resizeObserver.disconnect();
    this.term.dispose();
    this.el.remove();
  }

  /** @param {KeyboardEvent} event @returns {boolean} false = xterm ignores it */
  #keyFilter(event) {
    if (this.status === 'exited') {
      if (event.type === 'keydown') {
        if (event.key === 'Enter') this.hooks.restart(this);
        if (event.key === 'Escape') this.hooks.close(this);
      }
      // Every event type: the keypress after a swallowed keydown would still
      // reach xterm as typed data, and with broadcast on, every other terminal.
      return false;
    }
    if (event.type !== 'keydown') return true;
    const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
    // On a non-Latin layout (Arabic, Russian) event.key is the native letter;
    // the physical key then says which shortcut was meant.
    const letter = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace(/^Key/, '').toLowerCase();
    // Ctrl+C copies when there is a selection, otherwise it is SIGINT.
    if (ctrl && letter === 'c' && (event.shiftKey || this.term.hasSelection())) {
      // Ctrl+Shift+C with nothing selected must not empty the clipboard.
      if (this.term.hasSelection()) void window.hydra.writeClipboard(this.term.getSelection());
      this.term.clearSelection();
      event.preventDefault();
      return false;
    }
    // Ctrl+V / Ctrl+Shift+V paste text (Alt+V stays free for Claude's image paste).
    if (ctrl && letter === 'v') {
      event.preventDefault();
      void window.hydra.readClipboard().then((text) => text && this.paste(text));
      return false;
    }
    return true;
  }

  async #copyOrPaste() {
    if (this.term.hasSelection()) {
      await window.hydra.writeClipboard(this.term.getSelection());
      this.term.clearSelection();
    } else {
      const text = await window.hydra.readClipboard();
      if (text) this.paste(text);
    }
    this.term.focus();
  }

  /** @param {DragEvent} event */
  #dropFiles(event) {
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const paths = files.map((file) => window.hydra.pathForFile(file)).filter(Boolean);
    this.paste(paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ') + ' ');
    this.term.focus();
  }

  #renderTitle() {
    const folderName = this.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
    const title = this.displayTitle;
    this.#q('.pane-title').textContent = folderName && !this.customTitle ? `${title} · ${folderName}` : title;
    this.#q('.pane-head').title = `${this.agent.label} — ${this.folder}\nDrag to move or swap · double-click to zoom`;
  }

  /** @param {string} selector @returns {HTMLElement} */
  #q(selector) {
    return /** @type {HTMLElement} */ (this.el.querySelector(selector));
  }
}
