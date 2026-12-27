/** Settings of the app: drawing designs, and an overview of the boards. */
let Homey = null;

const find = (id) => document.getElementById(id);
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white', 'black'];
const MAX_UNDO = 50;

const state = {
  boards: [],
  designs: [],
  /** The design that is being changed. */
  design: null,
  /** `text`, `erase` or a code to paint with. */
  tool: 'text',
  cursor: { row: 0, col: 0 },
  undo: [],
  board: null,
  isDirty: false,
};
const canvas = new BoardView(find('canvas'));

const api = (method, path, body) => new Promise((resolve, reject) => {
  Homey.api(method, path, body ?? null, (error, result) => {
    if (error) reject(error instanceof Error ? error : new Error(error.message || String(error)));
    else resolve(result);
  });
});

const alertError = (error) => Homey.alert(error?.message || String(error), 'error');

const confirmAction = (question) => new Promise((resolve) => {
  Homey.confirm(question, 'warning', (error, isSure) => resolve(!error && Boolean(isSure)));
});

const sizeOf = (grid) => ({ rows: grid.length, cols: grid[0].length });

/** How a design is best shown: like the board it was made for. */
function getLook({ rows, cols }) {
  const board = state.boards.find((candidate) => candidate.rows === rows && candidate.cols === cols);
  const geometry = VB.detectGeometry(rows, cols);
  return {
    rows,
    cols,
    tileRows: geometry?.tileRows ?? rows,
    tileCols: geometry?.tileCols ?? cols,
    boardColor: board?.boardColor ?? 'black',
    heart: board?.heart ?? geometry?.model !== 'flagship',
  };
}

function drawBoard(grid, look) {
  const element = h('div', { role: 'img', 'aria-label': grid ? VB.gridToText(grid, look) : '' });
  const view = new BoardView(element);
  view.setBoard(look);
  view.setGrid(grid, { animate: false });
  return element;
}

// Overview

/** A name for a copy that no other design has. */
function getCopyName(name) {
  const isTaken = (candidate) => state.designs.some((design) => design.name.toLowerCase() === candidate.toLowerCase());
  const original = name.replace(/ \d+$/, '');
  const base = (isTaken(original) ? original : name).slice(0, find('name').maxLength - 4);
  let number = 2;
  while (isTaken(`${base} ${number}`)) number += 1;
  return `${base} ${number}`;
}

function renderDesigns() {
  find('no-designs').hidden = state.designs.length > 0;
  const designs = [...state.designs].sort((a, b) => a.name.localeCompare(b.name));
  find('designs').replaceChildren(...designs.map((design) => {
    const { rows, cols } = sizeOf(design.grid);
    const usable = state.boards.filter((board) => board.rows >= rows && board.cols >= cols);
    const target = usable.length > 1 && h('select', { 'aria-label': t('settings.board') }, usable.map(({ id, name }) => h('option', { value: id }, name)));
    return h('div', { class: 'item' }, [
      drawBoard(design.grid, getLook({ rows, cols })),
      h('h3', {}, `${design.name} `, h('small', {}, `${cols} × ${rows}`)),
      h('div', { class: 'links' }, [
        usable.length > 0 && h('button', {
          type: 'button', onclick: () => showOnBoard(design, target ? target.value : usable[0].id),
        }, t('settings.show')),
        target,
        h('button', { type: 'button', onclick: () => openEditor(design) }, t('settings.edit')),
        h('button', { type: 'button', onclick: () => openEditor({ name: getCopyName(design.name), grid: design.grid }) }, t('settings.duplicate')),
        h('button', { type: 'button', class: 'is-danger', onclick: () => removeDesign(design) }, t('settings.delete')),
      ]),
    ]);
  }));
}

function renderBoards() {
  find('no-boards').hidden = state.boards.length > 0;
  find('boards').replaceChildren(...state.boards.map((board) => h('div', { class: 'item' }, [
    drawBoard(board.grid, board),
    h('h3', {}, `${board.name} `, h('small', {}, `${board.cols} × ${board.rows}`)),
    board.grid && h('div', { class: 'links' }, h('button', {
      type: 'button', onclick: () => openEditor({ name: '', grid: board.grid }),
    }, t('settings.use_board'))),
  ])));
}

async function load() {
  [state.boards, state.designs] = await Promise.all([api('GET', '/boards'), api('GET', '/designs')]);
  renderDesigns();
  renderBoards();
}

async function removeDesign({ id, name }) {
  if (!await confirmAction(t('settings.delete_question', { name }))) return;
  try {
    await api('DELETE', `/designs/${encodeURIComponent(id)}`);
    await load();
  } catch (error) {
    alertError(error);
  }
}

/** The design with empty space around it, when the board is larger. */
function centerOn(grid, { rows, cols }) {
  const { rows: height, cols: width } = sizeOf(grid);
  return VB.pasteGrid(VB.createGrid(rows, cols), grid, Math.floor((rows - height) / 2), Math.floor((cols - width) / 2));
}

async function showOnBoard({ grid }, boardId) {
  const board = state.boards.find(({ id }) => id === boardId);
  try {
    const { outcome } = await api('POST', `/boards/${encodeURIComponent(boardId)}/grid`, { grid: centerOn(grid, board) });
    if (outcome !== 'shown') Homey.alert(t(`settings.outcome.${outcome}`), 'info');
  } catch (error) {
    alertError(error);
  }
}

// Editor

function openEditor({ id, name, grid }) {
  Object.assign(state, {
    design: { id }, undo: [], cursor: { row: 0, col: 0 }, isDirty: false,
  });
  const size = sizeOf(grid);
  find('name').value = name;
  find('placed').value = '';
  find('editor-error').hidden = true;
  renderSizes(size);
  setCanvas(grid);
  find('overview').hidden = true;
  find('editor').hidden = false;
  // On a phone the keyboard would cover the page
  selectTool('text', { focus: window.matchMedia('(hover: hover)').matches });
  window.scrollTo(0, 0);
}

function closeEditor() {
  state.design = null;
  find('editor').hidden = true;
  find('overview').hidden = false;
  window.scrollTo(0, 0);
}

function renderSizes(current) {
  const sizes = new Map();
  const add = (label, { rows, cols }) => {
    const key = `${cols}x${rows}`;
    if (!sizes.has(key)) sizes.set(key, `${label} (${cols} × ${rows})`);
  };
  add('Flagship', VB.MODELS.flagship);
  add('Note', VB.MODELS.note);
  VB.NOTE_ARRAY_PRESETS.forEach(({ tilesX, tilesY }) => add(`Note Array ${tilesX} × ${tilesY}`, VB.createGeometry('note-array', tilesX, tilesY)));
  state.boards.forEach((board) => add(board.name, board));
  add(t('settings.other_size'), current);
  find('size').replaceChildren(...Array.from(sizes, ([value, label]) => h('option', { value }, label)));
  find('size').value = `${current.cols}x${current.rows}`;
}

function setCanvas(grid) {
  canvas.setBoard(getLook(sizeOf(grid)));
  canvas.setGrid(grid, { animate: false });
  find('canvas').classList.add('is-editable');
  const { rows, cols } = sizeOf(grid);
  state.cursor.row = Math.min(state.cursor.row, rows - 1);
  state.cursor.col = Math.min(state.cursor.col, cols - 1);
  drawCursor();
  setDisabled(find('undo'), state.undo.length === 0);
}

function drawCursor() {
  const { row, col } = state.cursor;
  find('canvas').querySelector('.is-cursor')?.classList.remove('is-cursor');
  if (state.tool === 'text') canvas.flaps[row][col].classList.add('is-cursor');
}

function remember() {
  state.undo.push(VB.cloneGrid(canvas.shown));
  if (state.undo.length > MAX_UNDO) state.undo.shift();
  state.isDirty = true;
  setDisabled(find('undo'), false);
}

function selectTool(tool, { focus = true } = {}) {
  state.tool = tool;
  find('tool-text').classList.toggle('is-selected', tool === 'text');
  find('tool-erase').classList.toggle('is-selected', tool === 'erase');
  find('palette').childNodes.forEach((button) => button.classList.toggle('is-selected', Number(button.dataset.code) === tool));
  find('tool-hint').textContent = t(tool === 'text' ? 'settings.hint_text' : 'settings.hint_paint');
  setDisabled(find('fill'), tool === 'text');
  drawCursor();
  if (tool === 'text' && focus) find('typing').focus({ preventScroll: true });
}

const getPaint = () => (state.tool === 'erase' ? VB.BLANK : state.tool);

function moveCursor(steps) {
  const { rows, cols } = canvas.board;
  const position = state.cursor.row * cols + state.cursor.col + steps;
  const next = Math.max(0, Math.min(rows * cols - 1, position));
  state.cursor = { row: Math.floor(next / cols), col: next % cols };
  drawCursor();
}

function type(text) {
  const codes = VB.encodeText(text, { heart: canvas.board.heart });
  if (codes.length === 0) return;
  remember();
  codes.forEach((code) => {
    if (code === VB.NEWLINE) {
      state.cursor.col = 0;
      if (state.cursor.row < canvas.board.rows - 1) state.cursor.row += 1;
      drawCursor();
    } else if (code !== VB.SPRING) {
      canvas.setCode(state.cursor.row, state.cursor.col, code);
      moveCursor(1);
    }
  });
}

function onKey(event) {
  if (state.tool !== 'text') return;
  const { cols } = canvas.board;
  const moves = {
    ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols,
  };
  if (moves[event.key]) moveCursor(moves[event.key]);
  else if (event.key === 'Enter') type('\n');
  else if (event.key === 'Backspace') {
    remember();
    moveCursor(-1);
    canvas.setCode(state.cursor.row, state.cursor.col, VB.BLANK);
  } else if (event.key === 'Delete') {
    remember();
    canvas.setCode(state.cursor.row, state.cursor.col, VB.BLANK);
  } else return;
  event.preventDefault();
}

function setUpDrawing() {
  const element = find('canvas');
  let last = null;
  const paint = ({ row, col }) => {
    // Fast movements skip flaps, so fill in the ones in between
    const from = last ?? { row, col };
    const steps = Math.max(Math.abs(row - from.row), Math.abs(col - from.col), 1);
    for (let step = 0; step <= steps; step++) {
      canvas.setCode(
        Math.round(from.row + ((row - from.row) * step) / steps),
        Math.round(from.col + ((col - from.col) * step) / steps),
        getPaint(),
      );
    }
    last = { row, col };
  };
  element.addEventListener('pointerdown', (event) => {
    const position = canvas.locate(event.clientX, event.clientY);
    event.preventDefault();
    if (state.tool === 'text') {
      state.cursor = position;
      drawCursor();
      find('typing').focus({ preventScroll: true });
      return;
    }
    remember();
    last = null;
    paint(position);
    element.setPointerCapture(event.pointerId);
  });
  element.addEventListener('pointermove', (event) => {
    if (last) paint(canvas.locate(event.clientX, event.clientY));
  });
  ['pointerup', 'pointercancel'].forEach((name) => element.addEventListener(name, () => {
    last = null;
  }));
  element.addEventListener('focus', () => {
    if (state.tool === 'text') find('typing').focus({ preventScroll: true });
  });

  const typing = find('typing');
  typing.addEventListener('keydown', onKey);
  typing.addEventListener('input', (event) => {
    // Phones report what was typed here, and not as keys
    if (event.isComposing) return;
    type(typing.value);
    typing.value = '';
  });
  typing.addEventListener('compositionend', () => {
    type(typing.value);
    typing.value = '';
  });
}

async function save() {
  const error = find('editor-error');
  error.hidden = true;
  setDisabled(find('save'), true);
  try {
    await api('POST', '/designs', { id: state.design.id, name: find('name').value, grid: canvas.shown });
    await load();
    closeEditor();
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    setDisabled(find('save'), false);
  }
}

function setUpEditor() {
  find('palette').append(...COLORS.map((color) => {
    const code = VB.CHIP[color];
    return h('button', {
      type: 'button',
      'data-code': code,
      'aria-label': t(`colors.${color}`),
      style: `background:${VB.CHIP_COLORS[code]}`,
      onclick: () => selectTool(code),
    });
  }));
  find('tool-text').addEventListener('click', () => selectTool('text'));
  find('tool-erase').addEventListener('click', () => selectTool('erase'));
  find('undo').addEventListener('click', () => {
    const grid = state.undo.pop();
    if (!grid) return;
    const { rows, cols } = sizeOf(grid);
    find('size').value = `${cols}x${rows}`;
    setCanvas(grid);
  });
  const fill = (code) => {
    remember();
    const { rows, cols } = canvas.board;
    canvas.setGrid(VB.createGrid(rows, cols, code), { animate: false });
    drawCursor();
  };
  find('fill').addEventListener('click', () => fill(getPaint()));
  find('wipe').addEventListener('click', () => fill(VB.BLANK));
  find('size').addEventListener('change', () => {
    const [cols, rows] = find('size').value.split('x').map(Number);
    remember();
    setCanvas(centerOn(canvas.shown, { rows, cols }));
  });
  find('place').addEventListener('click', () => {
    remember();
    const text = find('placed').value;
    const { grid } = VB.layoutText(text, { ...canvas.board, justify: 'center', align: 'center' });
    // Only the text itself, so the drawing around it stays
    grid.forEach((line, row) => line.forEach((code, col) => {
      if (code !== VB.BLANK) canvas.setCode(row, col, code);
    }));
  });
  find('new').addEventListener('click', () => {
    const { rows, cols } = state.boards[0] ?? VB.MODELS.flagship;
    openEditor({ name: '', grid: VB.createGrid(rows, cols) });
  });
  find('save').addEventListener('click', save);
  find('close').addEventListener('click', async () => {
    if (!state.isDirty || await confirmAction(t('settings.close_question'))) closeEditor();
  });
  setUpDrawing();
}

window.onHomeyReady = async (homey) => {
  Homey = homey;
  translatePage();
  setUpEditor();
  try {
    await load();
  } catch (error) {
    alertError(error);
  }
  Homey.on('board', (board) => {
    const index = state.boards.findIndex(({ id }) => id === board.id);
    if (index < 0) return;
    state.boards[index] = board;
    if (!state.design) renderBoards();
  });
  Homey.ready();
};
