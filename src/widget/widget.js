/** Shows a board on the dashboard, and lets the user write on it. */
let Homey = null;

const find = (id) => document.getElementById(id);

const state = {
  id: null,
  board: null,
  designs: [],
  isWriting: false,
  /** Writing on the board itself, instead of in the text field. */
  isEditing: false,
  isBusy: false,
  /** Tells what happens with a message that isn't on the board right away. */
  notice: null,
  error: null,
  messageTimer: null,
  height: 0,
};
const view = new BoardView(find('board'));
let editor = null;

function updateHeight() {
  const height = Math.ceil(find('root').getBoundingClientRect().height);
  if (!height || height === state.height) return;
  state.height = height;
  Promise.resolve(Homey.setHeight(height)).catch(() => {});
}

/** The board as it would become with the text or the design that is being chosen. */
function getDraft() {
  const { board } = state;
  if (!state.isWriting) return null;
  const design = state.designs.find(({ id }) => id === find('design').value);
  if (design) return { grid: centerOn(design.grid, board), overflow: false };
  const text = find('text').value;
  if (!text.trim()) return null;
  return VB.layoutText(text.replace(/\s*\|\s*/g, '\n'), board);
}

function render({ animate = true } = {}) {
  const { board } = state;
  const status = find('status');
  if (!board) {
    status.hidden = false;
    status.classList.toggle('is-error', state.error !== null);
    find('status-text').textContent = state.error ?? t('widget.no_board');
    find('composer').hidden = true;
    find('board').hidden = true;
    status.style.paddingBottom = '10px';
    updateHeight();
    return;
  }

  find('board').hidden = false;
  status.style.paddingBottom = '';
  const { isEditing } = state;
  const canWrite = Homey.getSettings().controls !== false;
  const draft = isEditing ? null : getDraft();
  // While the user writes on the board, what is on the real one has to wait
  if (!isEditing) {
    view.setBoard(board);
    view.setGrid(draft ? draft.grid : board.grid, { animate: animate && !draft });
  }
  find('board').classList.toggle('is-tappable', canWrite);
  find('board').setAttribute('aria-label', board.grid ? VB.gridToText(board.grid, board) || t('widget.blank') : t('widget.unknown'));

  let message = null;
  if (state.error) message = state.error;
  else if (!board.isAvailable) message = t('widget.unavailable');
  else if (state.notice) message = state.notice;
  else if (draft?.overflow) message = t('widget.too_long');
  else if (isEditing) message = editor.hint;
  else if (state.isWriting) message = canWrite ? t('widget.write_hint') : null;
  else if (board.isTemporary) {
    message = board.temporaryUntil
      ? t('widget.temporary_until', { time: new Date(board.temporaryUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
      : t('widget.temporary');
  }
  status.hidden = message === null;
  status.classList.toggle('is-error', state.error !== null || !board.isAvailable);
  find('status-text').textContent = message ?? '';
  find('end-temporary').hidden = state.error !== null || !board.isTemporary || state.isWriting || isEditing || !board.isAvailable;

  find('composer').hidden = !canWrite;
  find('entry').hidden = isEditing;
  find('tools').hidden = !state.isWriting && !isEditing;
  find('chips').hidden = isEditing;
  find('chip-heart').hidden = !board.heart;
  editor.toolbar.hidden = !isEditing;
  ['undo', 'wipe', 'send-board'].forEach((id) => {
    find(id).hidden = !isEditing;
  });
  find('clear').hidden = isEditing;
  find('undo').disabled = !editor.canUndo;
  find('send-board').disabled = state.isBusy || !board.isAvailable;
  find('send').disabled = state.isBusy || !board.isAvailable || (!find('text').value.trim() && !find('design').value);
  find('clear').disabled = state.isBusy || !board.isAvailable;
  updateHeight();
}

/** Tell the user something for a while. */
function tell(message) {
  Object.assign(state, { error: null, notice: null, ...message });
  clearTimeout(state.messageTimer);
  state.messageTimer = setTimeout(() => {
    Object.assign(state, { error: null, notice: null });
    render();
  }, 8000);
}

const showError = (error) => tell({ error: error?.message || String(error) });

async function run(action) {
  Object.assign(state, { isBusy: true, error: null, notice: null });
  render();
  try {
    const { outcome } = await action();
    // What wasn't shown stays, so the user can send it in another way
    if (outcome !== 'skipped') stopWriting();
    if (outcome && outcome !== 'shown') tell({ notice: t(`outcome.${outcome}`) });
  } catch (error) {
    showError(error);
  } finally {
    state.isBusy = false;
    await refresh();
  }
}

function stopWriting() {
  state.isWriting = false;
  if (state.isEditing) {
    state.isEditing = false;
    editor.close();
  }
  find('text').value = '';
  find('text').style.height = '';
  find('design').value = '';
  find('text').blur();
}

/** The flap to go on with after a text, with a space in between. */
function findEnd(grid) {
  const row = grid.findLastIndex((line) => line.some((code) => code !== VB.BLANK));
  if (row < 0) return {};
  const col = grid[row].findLastIndex((code) => code !== VB.BLANK);
  return { row, col: Math.min(col + 2, grid[row].length - 1) };
}

/** Write on the board itself, going on with what it shows or with the text so far. */
function startEditing(position, tool = 'text') {
  const { board } = state;
  if (state.isEditing || state.isBusy || !board || Homey.getSettings().controls === false) return;
  const draft = getDraft()?.grid;
  const grid = draft ?? board.grid ?? VB.createGrid(board.rows, board.cols);
  stopWriting();
  state.isEditing = true;
  editor.open(grid, { ...(draft && findEnd(draft)), ...position, focus: tool === 'text' });
  if (tool !== 'text') editor.select(tool);
  loadDesigns();
}

async function refresh() {
  try {
    state.board = await Homey.api('GET', `/boards/${state.id}`);
  } catch (error) {
    if (!state.board) state.error = error?.message || String(error);
    else showError(error);
  }
  render();
}

async function loadDesigns() {
  const { board } = state;
  const designs = await Homey.api('GET', '/designs').catch(() => []);
  state.designs = designs
    .filter(({ grid }) => board && grid.length <= board.rows && grid[0].length <= board.cols)
    .sort((a, b) => a.name.localeCompare(b.name));
  const select = find('design');
  select.replaceChildren(
    h('option', { value: '' }, t('widget.design')),
    ...state.designs.map(({ id, name }) => h('option', { value: id }, name)),
  );
  select.hidden = state.designs.length === 0;
  updateHeight();
}

function insert(text) {
  const field = find('text');
  const { selectionStart: start, selectionEnd: end } = field;
  field.setRangeText(text, start, end, 'end');
  field.focus();
  onInput();
}

function onInput() {
  const field = find('text');
  find('design').value = '';
  field.style.height = 'auto';
  field.style.height = `${Math.min(field.scrollHeight + 2, 128)}px`;
  render();
}

function setUpControls() {
  translatePage();
  editor = new BoardEditor(view, { getLook: () => state.board, onChange: () => state.isEditing && render() });
  find('tools').prepend(editor.toolbar);
  find('board').addEventListener('click', (event) => startEditing(view.locate(event.clientX, event.clientY)));
  find('edit').addEventListener('click', () => startEditing());
  find('undo').addEventListener('click', () => editor.undo());
  find('wipe').addEventListener('click', () => {
    editor.fill(VB.BLANK);
    editor.moveTo(0, 0);
    editor.select('text');
  });

  find('chips').append(h('button', {
    type: 'button', class: 'is-emoji', 'aria-label': t('editor.emoji'), title: t('editor.emoji'), onclick: () => startEditing({}, 'emoji'),
  }, '🙂'), h('button', {
    type: 'button',
    id: 'chip-heart',
    'aria-label': '❤',
    onpointerdown: (event) => event.preventDefault(),
    onclick: () => insert('❤️'),
  }, '♥'), ...EDITOR_COLORS.map((color) => h('button', {
    type: 'button',
    'aria-label': t(`colors.${color}`),
    style: `background:${VB.CHIP_COLORS[VB.CHIP[color]]}`,
    // Keeps the keyboard open
    onpointerdown: (event) => event.preventDefault(),
    onclick: () => insert(Array.from(VB.decodeCode(VB.CHIP[color])).join('')),
  })));
  find('duration').append(...createDurations());

  find('text').addEventListener('focus', () => {
    if (state.isWriting) return;
    state.isWriting = true;
    render();
    loadDesigns();
  });
  find('text').addEventListener('input', onInput);
  find('design').addEventListener('change', () => {
    if (state.isEditing) {
      const design = state.designs.find(({ id }) => id === find('design').value);
      if (design) editor.replace(centerOn(design.grid, state.board));
      find('design').value = '';
      return;
    }
    find('text').value = '';
    find('text').style.height = '';
    render();
  });
  find('cancel').addEventListener('click', () => {
    stopWriting();
    render();
  });
  find('clear').addEventListener('click', () => run(() => Homey.api('POST', `/boards/${state.id}/clear`, {})));
  find('end-temporary').addEventListener('click', () => run(() => Homey.api('POST', `/boards/${state.id}/end-temporary`, {})));
  find('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    if (find(state.isEditing ? 'send-board' : 'send').disabled) return;
    try {
      Homey.hapticFeedback();
    } catch {
      // Only possible right after a touch, and not with a mouse or a keyboard
    }
    const duration = Number(find('duration').value);
    if (state.isEditing) {
      const { grid } = editor;
      run(() => Homey.api('POST', `/boards/${state.id}/grid`, { grid, duration }));
      return;
    }
    const text = find('text').value;
    const design = find('design').value;
    run(() => (design
      ? Homey.api('POST', `/boards/${state.id}/design`, { design, duration })
      : Homey.api('POST', `/boards/${state.id}/text`, { text, duration })));
  });
}

window.onHomeyReady = async (homey) => {
  Homey = homey;
  setUpControls();
  [state.id] = Homey.getDeviceIds();
  if (state.id) {
    Homey.on('board', (board) => {
      if (board.id !== state.id) return;
      state.board = board;
      render();
    });
    await refresh();
  }
  render({ animate: false });
  Homey.ready({ height: state.height || 200 });
  // Fonts and the size of the dashboard may still change
  new ResizeObserver(updateHeight).observe(find('root'));
};
