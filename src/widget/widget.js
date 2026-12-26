/** Shows a board on the dashboard, and lets the user write on it. */
let Homey = null;

const find = (id) => document.getElementById(id);
const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'violet', 'white', 'black'];
/** In minutes; 0 is a message that lasts. */
const DURATIONS = [0, 1, 5, 15, 60, 240];

const state = {
  id: null,
  board: null,
  designs: [],
  isWriting: false,
  isBusy: false,
  error: null,
  errorTimer: null,
  height: 0,
};
const view = new BoardView(find('board'));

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
  if (design) {
    const { grid } = design;
    const top = Math.floor((board.rows - grid.length) / 2);
    const left = Math.floor((board.cols - grid[0].length) / 2);
    return { grid: VB.pasteGrid(VB.createGrid(board.rows, board.cols), grid, top, left), overflow: false };
  }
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
  view.setBoard(board);
  const draft = getDraft();
  view.setGrid(draft ? draft.grid : board.grid, { animate: animate && !draft });
  find('board').setAttribute('aria-label', board.grid ? VB.gridToText(board.grid, board) || t('widget.blank') : t('widget.unknown'));

  let message = null;
  if (state.error) message = state.error;
  else if (!board.isAvailable) message = t('widget.unavailable');
  else if (draft?.overflow) message = t('widget.too_long');
  else if (state.isWriting) message = null;
  else if (board.isTemporary) {
    message = board.temporaryUntil
      ? t('widget.temporary_until', { time: new Date(board.temporaryUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })
      : t('widget.temporary');
  }
  status.hidden = message === null;
  status.classList.toggle('is-error', state.error !== null || !board.isAvailable);
  find('status-text').textContent = message ?? '';
  find('end-temporary').hidden = state.error !== null || !board.isTemporary || state.isWriting || !board.isAvailable;

  find('composer').hidden = Homey.getSettings().controls === false;
  find('tools').hidden = !state.isWriting;
  find('send').disabled = state.isBusy || !board.isAvailable || (!find('text').value.trim() && !find('design').value);
  find('clear').disabled = state.isBusy || !board.isAvailable;
  updateHeight();
}

function showError(error) {
  state.error = error?.message || String(error);
  clearTimeout(state.errorTimer);
  state.errorTimer = setTimeout(() => {
    state.error = null;
    render();
  }, 8000);
}

async function run(action) {
  state.isBusy = true;
  state.error = null;
  render();
  try {
    await action();
    stopWriting();
  } catch (error) {
    showError(error);
  } finally {
    state.isBusy = false;
    await refresh();
  }
}

function stopWriting() {
  state.isWriting = false;
  find('text').value = '';
  find('text').style.height = '';
  find('design').value = '';
  find('text').blur();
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
  find('chips').append(...COLORS.map((color) => h('button', {
    type: 'button',
    'aria-label': t(`colors.${color}`),
    style: `background:${VB.CHIP_COLORS[VB.CHIP[color]]}`,
    // Keeps the keyboard open
    onpointerdown: (event) => event.preventDefault(),
    onclick: () => insert(Array.from(VB.decodeCode(VB.CHIP[color])).join('')),
  })));
  find('duration').append(...DURATIONS.map((minutes) => {
    const key = minutes === 0 ? 'lasting' : minutes < 60 ? 'minutes' : 'hours';
    return h('option', { value: minutes * 60 }, t(`widget.duration.${key}`, { count: minutes < 60 ? minutes : minutes / 60 }));
  }));

  find('text').addEventListener('focus', () => {
    if (state.isWriting) return;
    state.isWriting = true;
    render();
    loadDesigns();
  });
  find('text').addEventListener('input', onInput);
  find('design').addEventListener('change', () => {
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
    if (find('send').disabled) return;
    Homey.hapticFeedback?.();
    const duration = Number(find('duration').value);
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
