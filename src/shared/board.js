/** In the units of `SIZES`. */
const FONT_SIZE = 33;

/**
 * Draws a board that turns its flaps like a real one.
 *
 * @example
 * const view = new BoardView(element);
 * view.setBoard({ rows: 6, cols: 22, boardColor: 'black' });
 * view.setGrid(grid);
 */
class BoardView {

  constructor(element) {
    this.element = element;
    this.element.classList.add('vb-board');
    this.flaps = [];
    this.shown = null;
    this.board = null;
    this.animation = 0;
    this.pen = document.createElement('canvas').getContext('2d');
    const resize = () => this.resize();
    if (typeof ResizeObserver === 'undefined') window.addEventListener('resize', resize);
    else new ResizeObserver(resize).observe(element);
  }

  /** @param {{ rows, cols, tileRows?, tileCols?, boardColor?, heart? }} board */
  setBoard({
    rows, cols, tileRows = rows, tileCols = cols, boardColor = 'black', heart = false,
  }) {
    const board = {
      rows, cols, tileRows, tileCols, boardColor, heart,
    };
    const isSame = this.board && Object.keys(board).every((key) => board[key] === this.board[key]);
    if (isSame) return;

    const isSameSize = this.board && ['rows', 'cols', 'tileRows', 'tileCols'].every((key) => board[key] === this.board[key]);
    this.board = board;
    const colors = VB.BOARD_COLORS[boardColor];
    Object.entries({ ...colors, heart: VB.HEART_COLOR }).forEach(([name, color]) => {
      this.element.style.setProperty(`--vb-${name}`, color);
    });
    if (!isSameSize) this.build();
    const grid = this.shown;
    this.shown = null;
    this.setGrid(isSameSize && grid ? grid : VB.createGrid(rows, cols), { animate: false });
  }

  build() {
    const { rows, cols } = this.board;
    this.stop();
    this.shown = null;
    this.element.textContent = '';
    this.flaps = Array.from({ length: rows }, () => Array.from({ length: cols }, () => {
      const flap = document.createElement('span');
      flap.className = 'vb-flap';
      this.element.append(flap);
      return flap;
    }));
    this.font = getComputedStyle(this.flaps[0][0]).fontFamily || 'sans-serif';
    this.width = 0;
    this.resize();
  }

  /** Position of a flap in the units of `SIZES`. */
  place(row, col) {
    const {
      flapWidth, flapHeight, gapX, gapY, margin, seam,
    } = VB.SIZES;
    const { tileRows, tileCols } = this.board;
    return {
      left: margin + col * (flapWidth + gapX) + Math.floor(col / tileCols) * seam,
      top: margin + row * (flapHeight + gapY) + Math.floor(row / tileRows) * seam,
    };
  }

  resize() {
    const width = this.element.clientWidth;
    if (!this.board || !width || width === this.width) return;
    this.width = width;
    const { rows, cols } = this.board;
    const { flapWidth, flapHeight, margin } = VB.SIZES;
    const last = this.place(rows - 1, cols - 1);
    const unit = width / (last.left + flapWidth + margin);
    const px = (value) => `${(value * unit).toFixed(2)}px`;
    this.element.style.setProperty('--vb-line-width', px(1));
    this.element.style.height = px(last.top + flapHeight + margin);
    this.flaps.forEach((line, row) => line.forEach((flap, col) => {
      const { left, top } = this.place(row, col);
      Object.assign(flap.style, {
        left: px(left), top: px(top), width: px(flapWidth), height: px(flapHeight), fontSize: px(FONT_SIZE),
      });
    }));
  }

  paint(flap, code) {
    const { heart, boardColor } = this.board;
    const isChip = VB.isChip(code);
    const isHeart = code === VB.SPECIAL && heart;
    const chip = code === VB.CHIP.filled ? (boardColor === 'white' ? VB.CHIP.black : VB.CHIP.white) : code;
    flap.classList.toggle('is-chip', isChip);
    flap.classList.toggle('is-heart', isHeart);
    flap.style.background = isChip ? VB.CHIP_COLORS[chip] : '';
    const text = isChip || code === VB.BLANK ? '' : isHeart ? '♥' : VB.decodeCode(code);
    const scale = this.squeeze(text);
    if (scale === 1) {
      flap.textContent = text;
      return;
    }
    const letter = document.createElement('span');
    letter.textContent = text;
    letter.style.transform = `${isHeart ? 'scale' : 'scaleX'}(${scale.toFixed(2)})`;
    flap.replaceChildren(letter);
  }

  /** A wide letter such as the W is narrower on a board, so it fits on its flap. */
  squeeze(text) {
    if (!text.trim()) return 1;
    this.pen.font = `500 ${FONT_SIZE}px ${this.font}`;
    return Math.min(1, (VB.SIZES.flapWidth - 1) / this.pen.measureText(text).width);
  }

  stop() {
    cancelAnimationFrame(this.animation);
    this.animation = 0;
  }

  /**
   * @param {number[][]|null} grid `null` when it isn't known what the board shows.
   * @param {{ animate?: boolean }} [options]
   */
  setGrid(grid, { animate = true } = {}) {
    this.element.classList.toggle('is-unknown', grid === null);
    const next = grid ?? VB.createGrid(this.board.rows, this.board.cols);
    if (next.length !== this.board.rows || next[0].length !== this.board.cols) return;
    const previous = this.shown;
    this.stop();
    this.shown = VB.cloneGrid(next);

    const isStill = !animate || !previous || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (isStill) {
      next.forEach((line, row) => line.forEach((code, col) => this.paint(this.flaps[row][col], code)));
      return;
    }

    // Every flap turns past a few others before it reaches the right one
    const turning = [];
    next.forEach((line, row) => line.forEach((code, col) => {
      if (code === previous[row][col]) {
        this.paint(this.flaps[row][col], code);
        return;
      }
      const turns = 3 + Math.floor(Math.random() * 5);
      turning.push({
        flap: this.flaps[row][col], code, turns, start: Math.random() * 250, turned: 0,
      });
    }));
    const codes = [...VB.VALID_CODES];
    let begin = null;
    const step = (time) => {
      begin ??= time;
      let isBusy = false;
      turning.forEach((item) => {
        const due = Math.min(item.turns, Math.floor((time - begin - item.start) / 75) + 1);
        if (due > item.turned) {
          item.turned = due;
          const isLast = due === item.turns;
          this.paint(item.flap, isLast ? item.code : codes[Math.floor(Math.random() * codes.length)]);
          item.flap.classList.remove('is-turning');
          void item.flap.offsetWidth; // Starts the animation again
          item.flap.classList.add('is-turning');
        }
        if (item.turned < item.turns) isBusy = true;
      });
      this.animation = isBusy ? requestAnimationFrame(step) : 0;
    };
    this.animation = requestAnimationFrame(step);
  }

  /** Change a single flap right away. */
  setCode(row, col, code) {
    this.shown[row][col] = code;
    this.paint(this.flaps[row][col], code);
  }

  /** The flap at a point on the screen, or the nearest one. */
  locate(clientX, clientY) {
    const bounds = this.element.getBoundingClientRect();
    const {
      flapWidth, flapHeight, margin, gapX, gapY,
    } = VB.SIZES;
    const { rows, cols } = this.board;
    const unit = (this.place(0, cols - 1).left + flapWidth + margin) / bounds.width;
    const find = (value, count, size, gap, position) => {
      for (let index = 0; index < count; index++) {
        if (value < position(index) + size + gap / 2) return index;
      }
      return count - 1;
    };
    return {
      row: find((clientY - bounds.top) * unit, rows, flapHeight, gapY, (row) => this.place(row, 0).top),
      col: find((clientX - bounds.left) * unit, cols, flapWidth, gapX, (col) => this.place(0, col).left),
    };
  }

}
