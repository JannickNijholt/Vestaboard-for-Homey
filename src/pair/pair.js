/**
 * The view to add a board, and to repair one. For a board that works, repairing
 * starts with writing on it: Homey has no other place for that at a device.
 */
const LOCAL_API_ADDRESS = 'vestaboard.com/local-api';
const TOKEN_ADDRESS = 'web.vestaboard.com';

const root = document.getElementById('vb-pair');

const state = {
  /** What the driver knows: the model, and the connections so far. */
  context: null,
  /** Boards on the network, or `null` while searching. */
  boards: null,
  /** Shows the outcome of the search that is going on. */
  onFound: null,
  /** Position of the Note that is being connected. */
  tile: { row: 0, col: 0 },
  host: '',
  /** What the boards show, by position; `cloud` holds the whole board. */
  grids: {},
  newKeys: [],
  name: '',
  boardColor: 'black',
  specialFlap: 'degree',
  connection: null,
};

const isArray = () => state.context.model === 'note-array';
const isDone = (row, col) => state.context.tiles.some((tile) => tile.row === row && tile.col === col);
const isLocalComplete = () => state.context.tiles.length > 0
  && state.context.tiles.length === state.context.tilesX * state.context.tilesY;

/** Errors that need other words here than on a device, by what was asked. */
const ERROR_TEXTS = {
  connect_local: { invalid_key: 'pair.local.invalid_key' },
  connect_cloud: { invalid_token: 'pair.cloud.invalid_token' },
  set_layout: { wrong_size: 'pair.arrange.invalid' },
};

/** Ask the driver something. Fails with a text for the user. */
async function ask(event, data) {
  const answer = await Homey.emit(event, data);
  if (answer?.ok) return answer.result;
  const text = ERROR_TEXTS[event]?.[answer?.code];
  const error = new Error((text && t(text, { max: state.context?.maxTiles })) || answer?.message || t('pair.unknown_error'));
  error.newKey = answer?.newKey;
  throw error;
}

function show(...children) {
  root.replaceChildren(...children.flat(Infinity).filter(Boolean));
  window.scrollTo(0, 0);
}

const heading = (title, intro) => h('header', { class: 'homey-header' }, [
  h('h1', { class: 'homey-title' }, title),
  intro && h('p', { class: 'homey-subtitle' }, intro),
]);

const button = (text, onclick, kind = 'homey-button-secondary-shadow vb-wide') => h('button', { type: 'button', class: kind, onclick }, text);
const smallButton = (text, onclick) => button(text, onclick, 'homey-button-secondary-small-shadow');

const field = (id, label, input, hint) => h('div', { class: 'homey-form-group' }, [
  h('label', { class: 'homey-form-label', for: id }, label),
  input,
  hint && h('small', { class: 'vb-hint' }, hint),
]);

const textInput = (id, attributes = {}) => h('input', {
  id, class: 'homey-form-input', type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', ...attributes,
});

/**
 * A list of steps, in which `{address}` becomes the address of a website. That
 * isn't a link: following one from here would end the pairing.
 */
const help = (title, steps, address, open = false) => h('details', { class: 'vb-help', open }, [
  h('summary', {}, title),
  h('ol', { class: 'vb-steps' }, steps.map((step) => {
    const [before, after] = t(step).split('{address}');
    return h('li', {}, before, after === undefined ? null : h('strong', { class: 'vb-address' }, address), after ?? null);
  })),
  h('p', { class: 'vb-hint' }, t('pair.leave'), state.context.isRepair ? '' : ` ${t('pair.leave_kept')}`),
]);

/** Shows a key that can't be requested again. */
const keyNotice = (key) => {
  const copied = h('span', {});
  return h('div', { class: 'vb-note' }, [
    h('strong', {}, t('pair.new_key.title')),
    h('code', { class: 'vb-key' }, key),
    h('p', {}, t('pair.new_key.text')),
    navigator.clipboard && smallButton(t('pair.new_key.copy'), () => {
      navigator.clipboard.writeText(key).then(() => {
        copied.textContent = ` ✓ ${t('pair.new_key.copied')}`;
      }, () => {});
    }),
    copied,
  ]);
};

/**
 * A form that is busy for a while, and may fail.
 *
 * @param {() => any[]} fields
 * @param {{ text: string, action: () => Promise<any> }} submit
 */
function form(fields, { text, action }) {
  const submitButton = h('button', { type: 'submit', class: 'homey-button-primary-full' }, text);
  const message = h('div', {});
  const setBusy = (isBusy) => {
    setDisabled(submitButton, isBusy);
    submitButton.classList.toggle('is-loading', isBusy);
  };
  return h('form', {
    class: 'homey-form',
    onsubmit: async (event) => {
      event.preventDefault();
      if (submitButton.disabled) return;
      setBusy(true);
      message.replaceChildren();
      try {
        await action();
      } catch (error) {
        message.replaceChildren(h('div', { class: 'vb-error', role: 'alert' }, error.message));
        if (error.newKey) message.append(keyNotice(error.newKey));
      } finally {
        setBusy(false);
      }
    },
  }, fields, message, submitButton);
}

// Steps

function showChoice() {
  const option = (kind, onclick) => h('button', { type: 'button', class: 'vb-card', onclick }, [
    h('strong', {}, t(`pair.choose.${kind}`)),
    h('small', {}, t(`pair.choose.${kind}_text`)),
  ]);
  show(
    heading(t('pair.choose.title'), t('pair.choose.text')),
    option('local', () => (isArray() ? showArrangement(showLocal) : showLocal())),
    option('cloud', showCloud),
  );
}

/** Choose how the Notes of an array hang. */
function showArrangement(next, previous = back) {
  const { context } = state;
  const isPreset = (tilesX, tilesY) => VB.NOTE_ARRAY_PRESETS.some((preset) => preset.tilesX === tilesX && preset.tilesY === tilesY);
  let { tilesX, tilesY } = context.tilesX * context.tilesY > 1 ? context : VB.NOTE_ARRAY_PRESETS[0];

  const map = (x, y) => h('div', { class: 'vb-map', style: `grid-template-columns:repeat(${x},16px)` },
    Array.from({ length: x * y }, () => h('span', {})));
  const options = h('div', { class: 'vb-options' });
  const numberInput = (id, value) => textInput(id, {
    type: 'number', min: 1, max: context.maxTiles, value, inputmode: 'numeric',
  });
  const across = numberInput('vb-across', tilesX);
  const down = numberInput('vb-down', tilesY);
  const size = h('p', { class: 'vb-quiet' });
  const update = () => {
    options.replaceChildren(...VB.NOTE_ARRAY_PRESETS.map((preset) => {
      const isSelected = preset.tilesX === tilesX && preset.tilesY === tilesY;
      return h('button', {
        type: 'button',
        class: `vb-card ${isSelected ? 'is-selected' : ''}`,
        'aria-pressed': String(isSelected),
        onclick: () => {
          ({ tilesX, tilesY } = preset);
          across.value = tilesX;
          down.value = tilesY;
          update();
        },
      }, map(preset.tilesX, preset.tilesY), `${preset.tilesX} × ${preset.tilesY}`);
    }));
    size.textContent = t('pair.arrange.size', {
      cols: tilesX * context.tileCols || 0, rows: tilesY * context.tileRows || 0,
    });
  };
  const read = () => {
    tilesX = Number(across.value);
    tilesY = Number(down.value);
    update();
  };
  across.addEventListener('input', read);
  down.addEventListener('input', read);
  update();

  show(
    heading(t('pair.arrange.title'), t('pair.arrange.text')),
    form([
      options,
      h('details', { class: 'vb-help', open: !isPreset(tilesX, tilesY) }, [
        h('summary', {}, t('pair.arrange.other')),
        field('vb-across', t('pair.arrange.across'), across),
        field('vb-down', t('pair.arrange.down'), down),
      ]),
      size,
    ], {
      text: t('pair.next'),
      action: async () => {
        Object.assign(context, await ask('set_layout', { tilesX, tilesY }));
        next();
      },
    }),
    button(t('pair.back'), previous),
  );
}

/** Where the back button leads: to what has been set up, or to the beginning. */
function back() {
  const { context } = state;
  const isArranged = !isArray() || context.tilesX * context.tilesY > 1;
  const isConnected = isArranged && (context.hasCloud || isLocalComplete());
  if (isConnected || context.isRepair) showFinish();
  else showChoice();
}

function selectNextTile() {
  const { tilesX, tilesY } = state.context;
  for (let row = 0; row < tilesY; row++) {
    for (let col = 0; col < tilesX; col++) {
      if (!isDone(row, col)) {
        state.tile = { row, col };
        return true;
      }
    }
  }
  return false;
}

/** Only one search at a time, for the page the user sees when it ends. */
async function search(update) {
  const isSearching = state.onFound !== null;
  state.boards = null;
  state.onFound = update;
  update();
  if (isSearching) return;
  const boards = await ask('discover').catch(() => []);
  const { onFound } = state;
  Object.assign(state, { boards, onFound: null });
  onFound();
}

function showLocal({ keepTile = false } = {}) {
  const { context } = state;
  if (!keepTile) {
    if (!isArray() || !selectNextTile()) state.tile = { row: 0, col: 0 };
  }
  const { row, col } = state.tile;
  const current = context.tiles.find((tile) => tile.row === row && tile.col === col);
  const host = textInput('vb-host', { value: current?.host ?? '', placeholder: '192.168.1.20' });
  const key = textInput('vb-key', { placeholder: current ? t('pair.local.key_known') : null });

  const list = h('div', {});
  const isTaken = (address) => context.tiles.some((tile) => tile.host === address && !(tile.row === row && tile.col === col));
  const update = () => {
    if (!list.isConnected && state.boards !== null) return;
    if (state.boards === null) {
      list.replaceChildren(h('p', { class: 'vb-busy' }, t('pair.local.searching')));
      return;
    }
    const usable = state.boards.filter((board) => board.enabled && !board.inUse && !isTaken(board.host));
    if (!host.value && usable.length > 0) host.value = usable[0].host;
    list.replaceChildren(
      ...state.boards.map((board) => {
        const isUsed = board.inUse || isTaken(board.host);
        const isSelected = host.value.trim() === board.host;
        return h('button', {
          type: 'button',
          class: `vb-card ${isSelected ? 'is-selected' : ''}`,
          disabled: isUsed,
          'aria-pressed': String(isSelected),
          onclick: () => {
            host.value = board.host;
            update();
          },
        }, h('strong', {}, board.name ?? 'Vestaboard'), h('small', {}, [
          board.host,
          isUsed ? ` · ${t('pair.local.in_use')}` : '',
          board.enabled ? '' : ` · ${t('pair.local.not_enabled')}`,
        ]));
      }),
      ...(state.boards.length === 0 ? [h('p', { class: 'vb-busy' }, t('pair.local.none_found'))] : []),
      h('p', {}, smallButton(t('pair.local.search_again'), () => search(update))),
    );
  };
  host.addEventListener('input', () => state.boards && update());

  const tiles = isArray() && h('div', {
    class: 'vb-tiles', style: `grid-template-columns:repeat(${context.tilesX},1fr)`,
  }, Array.from({ length: context.tilesX * context.tilesY }, (_, index) => {
    const position = { row: Math.floor(index / context.tilesX), col: index % context.tilesX };
    const isSelected = position.row === row && position.col === col;
    const done = isDone(position.row, position.col);
    return h('button', {
      type: 'button',
      class: `vb-tile ${isSelected ? 'is-selected' : ''} ${done ? 'is-done' : ''}`,
      'aria-label': `${t('pair.local.note', { row: position.row + 1, col: position.col + 1 })}${done ? ' ✓' : ''}`,
      'aria-pressed': String(isSelected),
      onclick: () => {
        state.tile = position;
        showLocal({ keepTile: true });
      },
    }, done ? '✓' : String(index + 1));
  }));

  show(
    heading(t('pair.local.title'), isArray() ? t('pair.local.text_array') : t('pair.local.text')),
    state.newKeys.map(keyNotice),
    tiles,
    isArray() && h('p', {}, h('strong', {}, t('pair.local.note', { row: row + 1, col: col + 1 }))),
    help(t('pair.local.help'), ['pair.local.help_1', 'pair.local.help_2', 'pair.local.help_3', 'pair.local.help_4'], LOCAL_API_ADDRESS, !current && context.tiles.length === 0),
    list,
    form([
      field('vb-host', t('pair.local.host'), host),
      field('vb-key', t('pair.local.key'), key, t('pair.local.key_hint')),
    ], {
      text: t('pair.connect'),
      action: async () => {
        const result = await ask('connect_local', {
          host: host.value, credential: key.value, row, col,
        });
        context.tiles = [
          ...context.tiles.filter((tile) => tile.row !== row || tile.col !== col), { row, col, host: result.host },
        ];
        state.grids[`${row}.${col}`] = result.grid;
        state.newKeys = result.newKeys;
        if (result.isComplete) showFinish();
        else showLocal();
      },
    }),
    isArray() && button(t('pair.arrange.change'), () => showArrangement(showLocal)),
    button(t('pair.back'), back),
  );
  if (state.boards === null) search(update);
  else update();
}

function showCloud() {
  const { context } = state;
  const token = textInput('vb-token');
  show(
    heading(t('pair.cloud.title'), t(isArray() ? 'pair.cloud.text_array' : 'pair.cloud.text')),
    help(t('pair.cloud.help'), ['pair.cloud.help_1', 'pair.cloud.help_2', 'pair.cloud.help_3'], TOKEN_ADDRESS, !context.hasCloud),
    form([
      field('vb-token', t('pair.cloud.token'), token),
    ], {
      text: t('pair.connect'),
      action: async () => {
        const result = await ask('connect_cloud', { token: token.value });
        context.hasCloud = true;
        Object.assign(context, { tilesX: result.tilesX, tilesY: result.tilesY });
        state.grids.cloud = result.grid;
        // Without a message on the board its size is unknown
        if (isArray() && !result.isLayoutKnown && context.tiles.length === 0) showArrangement(showFinish, showCloud);
        else showFinish();
      },
    }),
    button(t('pair.back'), back),
  );
}

/** What the board shows now, as far as we know. */
function getPreview() {
  const { grids, context } = state;
  const {
    tilesX, tilesY, tileRows, tileCols,
  } = context;
  if (context.tiles.some(({ row, col }) => grids[`${row}.${col}`])) {
    const grid = VB.createGrid(tilesY * tileRows, tilesX * tileCols);
    context.tiles.forEach(({ row, col }) => {
      const part = grids[`${row}.${col}`];
      if (part) VB.pasteGrid(grid, part, row * tileRows, col * tileCols);
    });
    return grid;
  }
  return grids.cloud ?? null;
}

function showFinish() {
  const { context } = state;
  const hasLocal = isLocalComplete();
  const isBoth = hasLocal && context.hasCloud;
  state.connection = isBoth ? state.connection ?? context.connection ?? 'local' : hasLocal ? 'local' : 'cloud';

  const card = (kind, isConnected, details, setUp) => h('div', { class: 'vb-card' }, h('div', { class: 'vb-row' }, [
    h('div', {}, [
      h('strong', {}, t(`pair.choose.${kind}`)),
      h('small', {}, isConnected ? `✓ ${details}` : t(`pair.finish.${kind}_missing`)),
    ]),
    h('div', { class: 'vb-buttons' }, [
      isConnected && isBoth && smallButton(t('pair.finish.remove'), async () => {
        Object.assign(context, await ask('forget', { connection: kind }));
        showFinish();
      }),
      smallButton(t(isConnected ? 'pair.finish.change' : 'pair.finish.set_up'), setUp),
    ]),
  ]));

  const localDetails = context.tiles.length > 1
    ? t('pair.finish.notes', { count: context.tiles.length })
    : context.tiles[0]?.host;
  const setUpLocal = () => {
    if (isArray() && context.tiles.length === 0 && !context.hasCloud) showArrangement(showLocal);
    else showLocal();
  };

  const grid = getPreview();
  const isShown = !context.isRepair && grid !== null;
  const preview = h('div', {});
  const view = new BoardView(preview);
  const drawPreview = () => {
    if (!isShown) return;
    view.setBoard({
      rows: context.tilesY * context.tileRows,
      cols: context.tilesX * context.tileCols,
      tileRows: context.tileRows,
      tileCols: context.tileCols,
      boardColor: state.boardColor,
      heart: context.model !== 'flagship' || state.specialFlap === 'heart',
    });
    view.setGrid(grid, { animate: false });
  };

  const choice = (key, title, values, { hint = null, onchange = null } = {}) => h('div', { class: 'homey-form-group' }, [
    h('fieldset', { class: 'homey-form-radio-set' }, [
      h('legend', { class: 'homey-form-radio-set-title' }, title),
      values.map(({ id, text }) => h('label', { class: 'homey-form-radio' }, [
        h('input', {
          class: 'homey-form-radio-input', type: 'radio', name: key, value: id, checked: state[key] === id, onchange: () => {
            state[key] = id;
            onchange?.();
          },
        }),
        h('span', { class: 'homey-form-radio-checkmark' }),
        h('span', { class: 'homey-form-radio-text' }, text),
      ])),
    ]),
    hint && h('small', { class: 'vb-hint' }, hint),
  ]);

  const name = textInput('vb-name', {
    value: state.name || context.name, maxlength: 60, autocapitalize: 'sentences', oninput: () => {
      state.name = name.value;
    },
  });

  show(
    context.isRepair ? heading(t('pair.repair.title'), t('pair.repair.text')) : heading(t('pair.finish.title'), isShown && t('pair.finish.text')),
    isShown && h('div', { class: 'vb-preview' }, preview),
    state.newKeys.map(keyNotice),
    form([
      !context.isRepair && [
        field('vb-name', t('pair.finish.name'), name),
        choice('boardColor', t('pair.finish.color'), [
          { id: 'black', text: t('pair.finish.black') },
          { id: 'white', text: t('pair.finish.white') },
        ], { onchange: drawPreview }),
        context.model === 'flagship' && choice('specialFlap', t('pair.finish.flap'), [
          { id: 'degree', text: `${t('pair.finish.degree')} °` },
          { id: 'heart', text: `${t('pair.finish.heart')} ♥` },
        ], { hint: t('pair.finish.flap_hint'), onchange: drawPreview }),
      ],
      h('div', { class: 'homey-form-group' }, [
        h('p', { class: 'homey-form-label' }, t('pair.finish.connections')),
        card('local', hasLocal, localDetails, setUpLocal),
        card('cloud', context.hasCloud, t('pair.finish.connected'), showCloud),
      ]),
      isBoth && choice('connection', t('pair.finish.preferred'), [
        { id: 'local', text: t('pair.choose.local') },
        { id: 'cloud', text: t('pair.choose.cloud') },
      ], { hint: t('pair.finish.preferred_hint') }),
    ], {
      text: t(context.isRepair ? 'pair.save' : 'pair.finish.add'),
      action: async () => {
        const device = await ask('finish', {
          name: name.value, boardColor: state.boardColor, specialFlap: state.specialFlap, connection: state.connection,
        });
        if (device) await Homey.createDevice(device);
        await Homey.done();
      },
    }),
    context.isRepair && button(t('pair.write.title'), showWriting),
  );
  drawPreview();
}

/** Write on the board, on exactly the flaps the user wants. */
function showWriting() {
  const { board } = state.context;
  const element = h('div', { tabindex: 0, role: 'application', 'aria-label': t('editor.canvas') });
  const hint = h('p', { class: 'vb-hint' });
  const result = h('p', { class: 'vb-result', role: 'status' });
  const duration = h('select', { id: 'vb-duration', class: 'homey-form-select' }, createDurations());
  const canvas = h('div', { class: 'vb-canvas' }, element);
  const editor = new BoardEditor(new BoardView(element), {
    getLook: () => board,
    onChange: () => {
      hint.textContent = editor.hint;
      setDisabled(undo, !editor.canUndo);
      result.textContent = '';
    },
  });
  const undo = smallButton(t('editor.undo'), () => editor.undo());
  const wipe = smallButton(t('editor.wipe'), () => {
    editor.fill(VB.BLANK);
    editor.moveTo(0, 0);
    editor.select('text');
  });

  show(
    heading(t('pair.write.title'), t('pair.write.text', { name: state.context.name })),
    form([
      canvas,
      editor.toolbar,
      hint,
      h('div', { class: 'vb-buttons vb-edits' }, undo, wipe),
      field('vb-duration', t('editor.duration.label'), duration),
    ], {
      text: t('editor.send'),
      action: async () => {
        const { grid } = editor;
        const { outcome } = await ask('show_grid', { grid, duration: Number(duration.value) });
        board.grid = VB.cloneGrid(grid);
        result.textContent = outcome === 'shown' ? `✓ ${t('pair.write.shown')}` : t(`outcome.${outcome}`);
      },
    }),
    result,
    button(t('pair.write.connections'), showFinish),
  );
  // The keyboard would cover the page, so that waits for a tap
  editor.open(board.grid ?? VB.createGrid(board.rows, board.cols), { focus: false });
}

/** Go on where the user was when the view closed. */
function showResumed() {
  const { hasCloud, isLayoutKnown, tiles } = state.context;
  if (hasCloud && tiles.length === 0 && !isLayoutKnown && isArray()) showArrangement(showFinish, showCloud);
  // The first Notes of an array can be connected without the others
  else if (hasCloud || isLocalComplete()) back();
  else showLocal();
  root.querySelector('header').after(h('div', { class: 'vb-note' }, [
    h('p', {}, t('pair.resumed')),
    smallButton(t('pair.restart'), async () => {
      const context = await ask('restart');
      Object.assign(state, {
        context, newKeys: [], grids: {}, connection: null,
      });
      showChoice();
    }),
  ]));
}

async function start() {
  Homey.setTitle?.(t('pair.title'));
  show(h('p', { class: 'vb-busy' }, t('pair.busy')));
  try {
    const context = await ask('context');
    Object.assign(state, { context, newKeys: context.newKeys });
    if (context.isResumed) showResumed();
    else if (context.board?.isAvailable) showWriting();
    else back();
  } catch (error) {
    show(h('div', { class: 'vb-error', role: 'alert' }, error.message), button(t('pair.retry'), start));
  }
}

start();
