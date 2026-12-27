const EDITOR_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white', 'black'];
const MAX_UNDO = 50;
/** How long a message can stay, in minutes; 0 is a message that lasts. */
const DURATIONS = [0, 1, 5, 15, 60, 240];
/** Always in the text field, so the keyboard of a phone has something to delete. */
const FILLER = '\u200b';

/**
 * Lets the user type and draw on a board, on exactly the flaps they want.
 *
 * @example
 * const editor = new BoardEditor(view, { getLook: () => board });
 * element.append(editor.toolbar);
 * editor.open(grid);
 */
class BoardEditor {

  /**
   * @param {BoardView} view
   * @param {object} options
   * @param {(size: { rows, cols }) => object} options.getLook What `setBoard` of the view needs.
   * @param {() => void} [options.onChange]
   */
  constructor(view, { getLook, onChange = () => {} }) {
    this.view = view;
    this.getLook = getLook;
    this.onChange = onChange;
    this.isOpen = false;
    /** `text`, `erase` or a code to paint with. */
    this.tool = 'text';
    this.history = [];
    this.moveTo(0, 0);

    // Receives what is typed, as only a text field brings up the keyboard
    this.field = h('textarea', {
      class: 'vb-typing', rows: 1, tabindex: -1, 'aria-hidden': 'true', autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'enter',
    });
    view.element.after(this.field);
    this.toolbar = this.createToolbar();
    this.listen();
  }

  createToolbar() {
    const tool = (id, attributes, ...children) => h('button', {
      type: 'button',
      'data-tool': id,
      // Keeps the keyboard open
      onmousedown: (event) => event.preventDefault(),
      onclick: () => this.select(id),
      ...attributes,
    }, ...children);
    const eraser = document.createElement('template');
    eraser.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 19h11M5 14l8-8a2 2 0 0 1 3 0l3 3a2 2 0 0 1 0 3l-7 7H9l-4-4a1 1 0 0 1 0-1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>';
    return h('div', { class: 'vb-tools', role: 'toolbar' }, [
      tool('text', { class: 'vb-tool', 'aria-label': t('editor.text'), title: t('editor.text') }, 'Aa'),
      h('div', { class: 'vb-palette' }, EDITOR_COLORS.map((color) => tool(VB.CHIP[color], {
        'aria-label': t(`colors.${color}`),
        style: `background:${VB.CHIP_COLORS[VB.CHIP[color]]}`,
      }))),
      tool('erase', { class: 'vb-tool', 'aria-label': t('editor.erase'), title: t('editor.erase') }, eraser.content),
    ]);
  }

  /** @returns {number[][]} */
  get grid() {
    return this.view.shown;
  }

  /**
   * @param {number[][]} grid
   * @param {{ row?: number, col?: number, focus?: boolean }} [options]
   */
  open(grid, { row = 0, col = 0, focus = true } = {}) {
    this.isOpen = true;
    this.history = [];
    this.view.element.classList.add('is-editable');
    this.setGrid(grid);
    this.moveTo(row, col);
    this.select('text', { focus });
  }

  close() {
    this.isOpen = false;
    this.view.element.classList.remove('is-editable');
    this.field.blur();
    this.drawCursor();
  }

  setGrid(grid) {
    this.view.setBoard(this.getLook({ rows: grid.length, cols: grid[0].length }));
    this.view.setGrid(grid, { animate: false });
    this.moveTo(Math.min(this.row, grid.length - 1), Math.min(this.col, grid[0].length - 1));
    this.onChange();
  }

  /** Change all of the board, in a way that can be undone. */
  replace(grid) {
    this.remember();
    this.setGrid(grid);
  }

  fill(code) {
    const { rows, cols } = this.view.board;
    this.replace(VB.createGrid(rows, cols, code));
  }

  get canUndo() {
    return this.history.length > 0;
  }

  remember() {
    this.isTyping = false;
    this.history.push(VB.cloneGrid(this.grid));
    if (this.history.length > MAX_UNDO) this.history.shift();
  }

  undo() {
    const grid = this.history.pop();
    if (!grid) return;
    this.setGrid(grid);
    this.resetTyping();
  }

  /** What the user can do now. */
  get hint() {
    return t(this.tool === 'text' ? 'editor.hint_text' : 'editor.hint_paint');
  }

  get paint() {
    return this.tool === 'erase' ? VB.BLANK : this.tool;
  }

  select(tool, { focus = true } = {}) {
    this.tool = tool;
    this.toolbar.querySelectorAll('[data-tool]').forEach((button) => {
      const isSelected = button.dataset.tool === String(tool);
      button.classList.toggle('is-selected', isSelected);
      button.setAttribute('aria-pressed', String(isSelected));
    });
    this.drawCursor();
    if (tool !== 'text') this.field.blur();
    else if (focus) this.focus();
    this.onChange();
  }

  /** Has to happen while the user touches the screen, or phones ignore it. */
  focus() {
    // Brings the keyboard back when it was put away
    if (document.activeElement === this.field) this.field.blur();
    this.field.focus({ preventScroll: true });
  }

  // Typing

  /** Go to a flap. A next line starts below it. */
  moveTo(row, col) {
    Object.assign(this, { row, col, margin: col });
    if (!this.field) return;
    this.resetTyping();
    this.drawCursor();
  }

  /** Go some flaps back or forward, over the end of a line if needed. */
  step(steps) {
    const { rows, cols } = this.view.board;
    const next = Math.max(0, Math.min(rows * cols - 1, this.row * cols + this.col + steps));
    this.row = Math.floor(next / cols);
    this.col = next % cols;
  }

  drawCursor() {
    this.view.element.querySelector('.is-cursor')?.classList.remove('is-cursor');
    const flap = this.view.flaps[this.row]?.[this.col];
    if (!this.isOpen || this.tool !== 'text' || !flap) return;
    flap.classList.add('is-cursor');
    // The page scrolls to the field, so it has to be where the user types
    const { element } = this.view;
    this.field.style.left = `${element.offsetLeft + flap.offsetLeft}px`;
    this.field.style.top = `${element.offsetTop + flap.offsetTop}px`;
  }

  resetTyping() {
    this.isTyping = false;
    /** What is in the field, in codes, and where each of them went. */
    this.typed = [];
    this.trail = [];
    this.emptyField();
  }

  emptyField() {
    this.field.value = FILLER;
    this.placeCaret();
  }

  /** Only in a field with the focus: Safari would move the focus along. */
  placeCaret() {
    const { length } = this.field.value;
    if (document.activeElement === this.field) this.field.setSelectionRange(length, length);
  }

  /**
   * Phones change words while the user is typing, so look at what became of the
   * text instead of at the keys.
   */
  onInput() {
    const { value } = this.field;
    if (this.tool !== 'text') {
      this.resetTyping();
      return;
    }
    const isDeleted = !value.includes(FILLER) && this.typed.length === 0 && value === '';
    const codes = VB.encodeText(value.replaceAll(FILLER, ''), { heart: this.view.board.heart })
      .filter((code) => code !== VB.SPRING);
    let same = 0;
    while (same < codes.length && codes[same] === this.typed[same]) same += 1;
    if (!isDeleted && same === codes.length && same === this.typed.length) return;

    if (!this.isTyping) this.remember();
    this.isTyping = true;
    if (isDeleted) {
      this.step(-1);
      this.view.setCode(this.row, this.col, VB.BLANK);
    }
    while (this.trail.length > same) this.takeBack();
    codes.slice(same).forEach((code) => this.put(code));
    this.typed = codes;
    if (codes.length === 0) this.emptyField();
    this.drawCursor();
    this.onChange();
  }

  put(code) {
    const { row, col } = this;
    const { rows } = this.view.board;
    this.trail.push({ row, col, code });
    if (code === VB.NEWLINE) {
      if (row < rows - 1) Object.assign(this, { row: row + 1, col: this.margin });
      return;
    }
    this.view.setCode(row, col, code);
    this.step(1);
  }

  takeBack() {
    const { row, col, code } = this.trail.pop();
    Object.assign(this, { row, col });
    if (code !== VB.NEWLINE) this.view.setCode(row, col, VB.BLANK);
  }

  onKey(event) {
    if (this.tool !== 'text') return;
    const { rows } = this.view.board;
    const { row, col } = this;
    if (event.key === 'Delete') {
      this.remember();
      this.view.setCode(row, col, VB.BLANK);
      this.resetTyping();
      this.onChange();
    } else if (event.key === 'ArrowUp') this.moveTo(Math.max(0, row - 1), col);
    else if (event.key === 'ArrowDown') this.moveTo(Math.min(rows - 1, row + 1), col);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      this.step(event.key === 'ArrowLeft' ? -1 : 1);
      this.moveTo(this.row, this.col);
    } else return;
    event.preventDefault();
  }

  // Pointing

  listen() {
    const { element } = this.view;
    let last = null;
    const draw = ({ row, col }) => {
      // Fast movements skip flaps, so fill in the ones in between
      const from = last ?? { row, col };
      const steps = Math.max(Math.abs(row - from.row), Math.abs(col - from.col), 1);
      for (let step = 0; step <= steps; step++) {
        this.view.setCode(
          Math.round(from.row + ((row - from.row) * step) / steps),
          Math.round(from.col + ((col - from.col) * step) / steps),
          this.paint,
        );
      }
      this.onChange();
    };
    const point = (event) => {
      const position = this.view.locate(event.clientX, event.clientY);
      // With a finger it's hard to hit a flap at once, so the cursor follows
      if (this.tool === 'text') this.moveTo(position.row, position.col);
      else draw(position);
      last = position;
    };

    element.addEventListener('pointerdown', (event) => {
      if (!this.isOpen) return;
      if (this.tool !== 'text') this.remember();
      last = null;
      point(event);
      element.setPointerCapture(event.pointerId);
    });
    element.addEventListener('pointermove', (event) => {
      if (last) point(event);
    });
    ['pointerup', 'pointercancel'].forEach((name) => element.addEventListener(name, () => {
      if (last && this.tool === 'text' && name === 'pointerup') this.focus();
      last = null;
    }));
    // Not every phone shows its keyboard on the event above
    element.addEventListener('click', () => {
      if (this.isOpen && this.tool === 'text' && document.activeElement !== this.field) this.focus();
    });
    // Would take the focus away from the field, and with it the keyboard
    element.addEventListener('mousedown', (event) => this.isOpen && event.preventDefault());
    element.addEventListener('focus', () => this.isOpen && this.tool === 'text' && this.focus());
    this.field.addEventListener('focus', () => this.placeCaret());
    this.field.addEventListener('keydown', (event) => this.onKey(event));
    this.field.addEventListener('input', () => this.onInput());
  }

}

/** The grid in the middle of a board that may be larger. */
function centerOn(grid, { rows, cols }) {
  const top = Math.floor((rows - grid.length) / 2);
  const left = Math.floor((cols - grid[0].length) / 2);
  return VB.pasteGrid(VB.createGrid(rows, cols), grid, top, left);
}

/** The choices for how long a message stays, in seconds. */
const createDurations = () => DURATIONS.map((minutes) => {
  const key = minutes === 0 ? 'lasting' : minutes < 60 ? 'minutes' : 'hours';
  return h('option', { value: minutes * 60 }, t(`editor.duration.${key}`, { count: minutes < 60 ? minutes : minutes / 60 }));
});
