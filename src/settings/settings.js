/** Settings of the app: drawing designs, and an overview of the boards. */
let Homey = null;

const find = (id) => document.getElementById(id);

const state = {
  boards: [],
  designs: [],
  /** The design that is being changed. */
  design: null,
};
let editor = null;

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

async function showOnBoard({ grid }, boardId) {
  const board = state.boards.find(({ id }) => id === boardId);
  try {
    const { outcome } = await api('POST', `/boards/${encodeURIComponent(boardId)}/grid`, { grid: centerOn(grid, board) });
    if (outcome !== 'shown') Homey.alert(t(`outcome.${outcome}`), 'info');
  } catch (error) {
    alertError(error);
  }
}

// Editor

function openEditor({ id, name, grid }) {
  state.design = { id };
  find('name').value = name;
  find('placed').value = '';
  find('editor-error').hidden = true;
  renderSizes(sizeOf(grid));
  find('overview').hidden = true;
  find('editor').hidden = false;
  // On a phone the keyboard would cover the page
  editor.open(grid, { focus: window.matchMedia('(hover: hover)').matches });
  window.scrollTo(0, 0);
}

function closeEditor() {
  state.design = null;
  editor.close();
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

/** The name of a size follows the canvas, also when something is undone. */
function onEdit() {
  const { rows, cols } = sizeOf(editor.grid);
  find('size').value = `${cols}x${rows}`;
  find('tool-hint').textContent = editor.hint;
  setDisabled(find('undo'), !editor.canUndo);
  setDisabled(find('fill'), editor.tool === 'text');
}

async function save() {
  const error = find('editor-error');
  error.hidden = true;
  setDisabled(find('save'), true);
  try {
    await api('POST', '/designs', { id: state.design.id, name: find('name').value, grid: editor.grid });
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
  editor = new BoardEditor(new BoardView(find('canvas')), { getLook, onChange: onEdit });
  find('tool-hint').before(editor.toolbar);
  find('undo').addEventListener('click', () => editor.undo());
  find('fill').addEventListener('click', () => editor.fill(editor.paint));
  find('wipe').addEventListener('click', () => editor.fill(VB.BLANK));
  find('size').addEventListener('change', () => {
    const [cols, rows] = find('size').value.split('x').map(Number);
    editor.replace(centerOn(editor.grid, { rows, cols }));
  });
  find('place').addEventListener('click', () => {
    const { grid } = VB.layoutText(find('placed').value, { ...editor.view.board, justify: 'center', align: 'center' });
    // Only the text itself, so the drawing around it stays
    editor.replace(grid.map((line, row) => line.map((code, col) => (code === VB.BLANK ? editor.grid[row][col] : code))));
  });
  find('new').addEventListener('click', () => {
    const { rows, cols } = state.boards[0] ?? VB.MODELS.flagship;
    openEditor({ name: '', grid: VB.createGrid(rows, cols) });
  });
  find('save').addEventListener('click', save);
  find('close').addEventListener('click', async () => {
    if (!editor.canUndo || await confirmAction(t('settings.close_question'))) closeEditor();
  });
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
