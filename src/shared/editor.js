const EDITOR_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white', 'black'];
/** Emoji that become text on a board. */
const EDITOR_SMILEYS = ['🙂', '😀', '😂', '😉', '😎', '😛', '😮', '😕', '🙁', '😢', '😭', '😍', '👍', '👎'];
const MAX_UNDO = 50;
/** How long a message can stay, in minutes; 0 is a message that lasts. */
const DURATIONS = [0, 1, 5, 15, 60, 240];
/** Always in the text field, so the keyboard of a phone has something to delete. */
const FILLER = '\u200b';
/** Flaps in pixels: the board scrolls when they get too small to tap. */
const FLAP_SIZE = { min: 13, large: 18 };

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
    /** `text`, `emoji`, `erase` or a code to paint with. */
    this.tool = 'text';
    this.history = [];
    this.moveTo(0, 0);

    // Receives what is typed, as only a text field brings up the keyboard
    this.field = h('textarea', {
      class: 'vb-typing', rows: 1, tabindex: -1, 'aria-label': t('editor.canvas'), autocomplete: 'off', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'enter',
    });
    this.scroller = h('div', { class: 'vb-scroller' });
    view.element.replaceWith(this.scroller);
    this.scroller.append(view.element, this.field);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.fit()).observe(this.scroller);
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
    const draw = (path) => {
      const template = document.createElement('template');
      template.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round">${path}</svg>`;
      return template.content;
    };
    this.emoji = h('div', { class: 'vb-emoji', hidden: true });
    return h('div', {}, [
      h('div', { class: 'vb-tools', role: 'toolbar' }, [
        tool('text', { class: 'vb-tool', 'aria-label': t('editor.text'), title: t('editor.text') }, 'Aa'),
        tool('emoji', { class: 'vb-tool', 'aria-label': t('editor.emoji'), title: t('editor.emoji') }, draw('<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.2 4.2 0 0 0 7 0M9 9.5v.4M15 9.5v.4"/>')),
        h('div', { class: 'vb-palette' }, EDITOR_COLORS.map((color) => tool(VB.CHIP[color], {
          'aria-label': t(`colors.${color}`),
          style: `background:${VB.CHIP_COLORS[VB.CHIP[color]]}`,
        }))),
        tool('erase', { class: 'vb-tool', 'aria-label': t('editor.erase'), title: t('editor.erase') }, draw('<path d="M8 19h11M5 14l8-8a2 2 0 0 1 3 0l3 3a2 2 0 0 1 0 3l-7 7H9l-4-4a1 1 0 0 1 0-1z"/>')),
      ]),
      this.emoji,
    ]);
  }

  /** The emoji to choose from: symbols on a single flap first, as only those are really on a board. */
  fillEmoji() {
    const { heart } = this.view.board;
    const choice = (emoji, onclick, ...content) => h('button', { type: 'button', 'aria-label': emoji, onclick }, content);
    const symbols = [VB.SPECIAL, ...EDITOR_COLORS.map((color) => VB.CHIP[color])];
    this.emoji.replaceChildren(
      h('p', {}, t('editor.emoji_flap')),
      h('div', { class: 'vb-symbols' }, symbols.map((code) => {
        const symbol = VB.decodeCode(code, { heart });
        const isChip = VB.isChip(code);
        return choice(symbol, () => this.insert(symbol), h('b', {
          class: isChip || !heart ? null : 'is-heart', style: isChip ? `background:${VB.CHIP_COLORS[code]}` : null,
        }, isChip ? '' : heart ? '♥' : symbol));
      })),
      h('p', {}, t('editor.emoji_text')),
      h('div', { class: 'vb-smileys' }, EDITOR_SMILEYS.map((emoji) => choice(
        emoji,
        () => this.insert(emoji),
        h('span', {}, emoji),
        h('small', {}, VB.encodeText(emoji, { heart }).map((code) => (code === VB.SPECIAL ? h('i', {}, '♥') : VB.decodeCode(code)))),
      ))),
      h('p', {}, t('editor.emoji_drawing')),
      h('div', { class: 'vb-pictures' }, VB.PICTURES.map((picture) => choice(
        picture.emoji,
        () => this.insertPicture(picture),
        h('span', {}, picture.emoji),
        h('div', { class: 'vb-picture', style: `grid-template-columns:repeat(${picture.grid[0].length},4px)` }, picture.grid.flat().map((code) => (
          h('b', { style: code === null ? null : `background:${VB.CHIP_COLORS[code] ?? '#fff'}` })
        ))),
      ))),
    );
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
    this.fit();
    this.drawCursor();
  }

  /** Makes a large board wider than the screen while the user writes on it. */
  fit() {
    const { element, board } = this.view;
    const { clientWidth } = this.scroller;
    if (!board || !clientWidth) return;
    const isWide = this.isOpen && clientWidth / board.cols < FLAP_SIZE.min;
    element.style.width = isWide ? `${board.cols * FLAP_SIZE.large}px` : '';
    this.view.resize();
    // Without this, a finger on such a board couldn't scroll
    element.classList.toggle('is-large', isWide || element.clientHeight > window.screen.height / 2);
  }

  setGrid(grid) {
    this.view.setBoard(this.getLook({ rows: grid.length, cols: grid[0].length }));
    this.view.setGrid(grid, { animate: false });
    this.fit();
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
    this.history.push({ grid: VB.cloneGrid(this.grid), row: this.row, col: this.col });
    if (this.history.length > MAX_UNDO) this.history.shift();
  }

  undo() {
    const last = this.history.pop();
    if (!last) return;
    this.setGrid(last.grid);
    this.moveTo(last.row, last.col);
  }

  /** What the user can do now. */
  get hint() {
    if (this.tool === 'emoji') return t('editor.hint_emoji');
    return t(this.tool === 'text' ? 'editor.hint_text' : 'editor.hint_paint');
  }

  /** Whether the user points at a flap to put something there, instead of painting it. */
  get hasCursor() {
    return this.tool === 'text' || this.tool === 'emoji';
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
    this.view.element.classList.toggle('is-painting', !this.hasCursor);
    this.emoji.hidden = tool !== 'emoji';
    if (tool === 'emoji') this.fillEmoji();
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
    if (!this.isOpen || !this.hasCursor || !flap) return;
    flap.classList.add('is-cursor');
    // The page scrolls to the field, so it has to be where the user types
    const { offsetLeft: left, offsetTop: top, offsetWidth: width } = flap;
    this.field.style.left = `${left}px`;
    this.field.style.top = `${top}px`;
    const { scroller } = this;
    if (left < scroller.scrollLeft) scroller.scrollLeft = left;
    else scroller.scrollLeft = Math.max(scroller.scrollLeft, left + width - scroller.clientWidth);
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

  onInput() {
    const { value } = this.field;
    if (this.tool !== 'text') {
      this.resetTyping();
      return;
    }
    // The text around a picture counts too
    this.follow(value);
    const picture = VB.findPicture(value);
    if (picture) this.insertPicture(picture);
  }

  /**
   * Phones change words while the user is typing, so look at what became of the
   * text instead of at the keys.
   */
  follow(value) {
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

  /** Put a text on the board, from the cursor. */
  insert(text) {
    this.remember();
    VB.encodeText(text, { heart: this.view.board.heart }).forEach((code) => this.put(code));
    this.resetTyping();
    this.drawCursor();
    this.onChange();
  }

  /** Put a drawing on the board, from the cursor or as close to it as it fits. */
  insertPicture({ grid }) {
    const { rows, cols } = this.view.board;
    const top = Math.max(0, Math.min(this.row, rows - grid.length));
    const left = Math.max(0, Math.min(this.col, cols - grid[0].length));
    this.remember();
    grid.forEach((line, row) => line.forEach((code, col) => {
      if (code !== null) this.view.setCode(top + row, left + col, code);
    }));
    // The next one gets some space
    this.moveTo(this.row, Math.min(left + grid[0].length + 1, cols - 1));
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
      if (this.hasCursor) this.moveTo(position.row, position.col);
      else draw(position);
      last = position;
    };

    element.addEventListener('pointerdown', (event) => {
      if (!this.isOpen) return;
      if (!this.hasCursor) this.remember();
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
    element.addEventListener('focus', (event) => {
      // Someone who tabs back from the field wants to leave the board
      if (this.isOpen && this.tool === 'text' && event.relatedTarget !== this.field) this.focus();
    });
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
