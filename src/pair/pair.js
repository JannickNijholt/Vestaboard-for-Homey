/** The view to add a board, and to repair one. */
const LOCAL_API_URL = 'https://www.vestaboard.com/local-api';
const TOKEN_URL = 'https://web.vestaboard.com';

const root = document.getElementById('vb-pair');

const state = {
  /** What the driver knows: the model, and the connections so far. */
  context: null,
  /** Boards on the network, or `null` while searching. */
  boards: null,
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

/** Ask the driver something. Fails with a text for the user. */
async function ask(event, data) {
  const answer = await Homey.emit(event, data);
  if (answer?.ok) return answer.result;
  const error = new Error(answer?.message || t('pair.unknown_error'));
  error.newKey = answer?.newKey;
  throw error;
}

function show(...children) {
  root.replaceChildren(...children.flat(Infinity).filter(Boolean));
  window.scrollTo(0, 0);
}

const heading = (title, intro) => [
  h('h1', { class: 'vb-heading' }, title),
  intro && h('p', { class: 'vb-intro' }, intro),
];

const button = (text, onclick, kind = '') => h('button', { type: 'button', class: `vb-button ${kind}`, onclick }, text);

const link = (url) => h('a', {
  href: url,
  target: '_blank',
  rel: 'noopener',
  onclick: (event) => {
    if (typeof Homey.openURL !== 'function') return;
    event.preventDefault();
    Homey.openURL(url);
  },
}, url.replace(/^https:\/\/(www\.)?/, ''));

/** A list of steps, in which `{link}` becomes a link. */
const help = (title, steps, url, open = false) => h('details', { class: 'vb-help', open }, [
  h('summary', {}, title),
  h('ol', { class: 'vb-steps' }, steps.map((step) => {
    const [before, after] = t(step).split('{link}');
    return h('li', {}, before, after === undefined ? null : link(url), after ?? null);
  })),
]);

/** Shows a key that can't be requested again. */
const keyNotice = (key) => {
  const copied = h('span', {});
  return h('div', { class: 'vb-note' }, [
    h('strong', {}, t('pair.new_key.title')),
    h('code', { class: 'vb-key' }, key),
    h('p', {}, t('pair.new_key.text')),
    navigator.clipboard && button(t('pair.new_key.copy'), () => {
      navigator.clipboard.writeText(key).then(() => {
        copied.textContent = ` ✓ ${t('pair.new_key.copied')}`;
      }, () => {});
    }, 'is-small'),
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
  const submitButton = h('button', { type: 'submit', class: 'vb-button is-primary' }, text);
  const message = h('div', {});
  return h('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      if (submitButton.disabled) return;
      submitButton.disabled = true;
      submitButton.textContent = t('pair.busy');
      message.replaceChildren();
      try {
        await action();
      } catch (error) {
        message.replaceChildren(h('div', { class: 'vb-error', role: 'alert' }, error.message));
        if (error.newKey) message.append(keyNotice(error.newKey));
      } finally {
        submitButton.disabled = false;
        submitButton.textContent = text;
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
function showArrangement(next) {
  const { context } = state;
  const isPreset = (tilesX, tilesY) => VB.NOTE_ARRAY_PRESETS.some((preset) => preset.tilesX === tilesX && preset.tilesY === tilesY);
  let { tilesX, tilesY } = context.tilesX * context.tilesY > 1 ? context : VB.NOTE_ARRAY_PRESETS[0];

  const map = (x, y) => h('span', { class: 'vb-map', style: `display:grid;grid-template-columns:repeat(${x},16px);justify-content:center;opacity:1;background:none` },
    Array.from({ length: x * y }, () => h('span', { style: 'height:7px' })));
  const options = h('div', { class: 'vb-options' });
  const across = h('input', {
    id: 'vb-across', type: 'number', min: 1, max: context.maxTiles, value: tilesX, inputmode: 'numeric',
  });
  const down = h('input', {
    id: 'vb-down', type: 'number', min: 1, max: context.maxTiles, value: tilesY, inputmode: 'numeric',
  });
  const size = h('p', { class: 'vb-intro' });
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
        h('div', { class: 'vb-field' }, h('label', { for: 'vb-across' }, t('pair.arrange.across')), across),
        h('div', { class: 'vb-field' }, h('label', { for: 'vb-down' }, t('pair.arrange.down')), down),
      ]),
      size,
    ], {
      text: t('pair.next'),
      action: async () => {
        Object.assign(context, await ask('set_layout', { tilesX, tilesY }));
        next();
      },
    }),
    button(t('pair.back'), back),
  );
}

/** Where the back button leads: to what has been set up, or to the beginning. */
function back() {
  const hasConnection = state.context.hasCloud || isLocalComplete();
  if (hasConnection || state.context.isRepair) showFinish();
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

async function search(update) {
  state.boards = null;
  update();
  try {
    state.boards = await ask('discover');
  } catch {
    state.boards = [];
  }
  update();
}

function showLocal({ keepTile = false } = {}) {
  const { context } = state;
  if (!keepTile) {
    if (!isArray() || !selectNextTile()) state.tile = { row: 0, col: 0 };
  }
  const { row, col } = state.tile;
  const current = context.tiles.find((tile) => tile.row === row && tile.col === col);
  const host = h('input', {
    id: 'vb-host', type: 'text', value: current?.host ?? '', placeholder: '192.168.1.20', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
  });
  const key = h('input', {
    id: 'vb-key', type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: current ? t('pair.local.key_known') : '',
  });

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
      h('p', {}, button(t('pair.local.search_again'), () => search(update), 'is-small')),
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
    help(t('pair.local.help'), ['pair.local.help_1', 'pair.local.help_2', 'pair.local.help_3', 'pair.local.help_4'], LOCAL_API_URL, !current && context.tiles.length === 0),
    list,
    form([
      h('div', { class: 'vb-field' }, h('label', { for: 'vb-host' }, t('pair.local.host')), host),
      h('div', { class: 'vb-field' }, h('label', { for: 'vb-key' }, t('pair.local.key')), key, h('small', {}, t('pair.local.key_hint'))),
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
        if (result.newKey) state.newKeys.push(result.newKey);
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
  const token = h('input', {
    id: 'vb-token', type: 'text', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false',
  });
  show(
    heading(t('pair.cloud.title'), t(isArray() ? 'pair.cloud.text_array' : 'pair.cloud.text')),
    help(t('pair.cloud.help'), ['pair.cloud.help_1', 'pair.cloud.help_2', 'pair.cloud.help_3'], TOKEN_URL, !context.hasCloud),
    form([
      h('div', { class: 'vb-field' }, h('label', { for: 'vb-token' }, t('pair.cloud.token')), token),
    ], {
      text: t('pair.connect'),
      action: async () => {
        const result = await ask('connect_cloud', { token: token.value });
        context.hasCloud = true;
        Object.assign(context, { tilesX: result.tilesX, tilesY: result.tilesY });
        state.grids.cloud = result.grid;
        // Without a message on the board its size is unknown
        if (isArray() && !result.isLayoutKnown && context.tiles.length === 0) showArrangement(showFinish);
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
    h('div', {}, button(t(isConnected ? 'pair.finish.change' : 'pair.finish.set_up'), setUp, 'is-small')),
  ]), isConnected && isBoth && h('p', { style: 'margin:10px 0 0' }, button(t('pair.finish.remove'), async () => {
    Object.assign(context, await ask('forget', { connection: kind }));
    showFinish();
  }, 'is-small')));

  const localDetails = context.tiles.length > 1
    ? t('pair.finish.notes', { count: context.tiles.length })
    : context.tiles[0]?.host;
  const setUpLocal = () => {
    if (isArray() && context.tiles.length === 0 && !context.hasCloud) showArrangement(showLocal);
    else showLocal();
  };

  const preview = h('div', {});
  const view = new BoardView(preview);
  const drawPreview = () => {
    view.setBoard({
      rows: context.tilesY * context.tileRows,
      cols: context.tilesX * context.tileCols,
      tileRows: context.tileRows,
      tileCols: context.tileCols,
      boardColor: state.boardColor,
      heart: context.model !== 'flagship' || state.specialFlap === 'heart',
    });
    view.setGrid(getPreview(), { animate: false });
  };

  const choice = (name, values, onchange) => h('div', { class: 'vb-swatches' }, values.map(({ id, text, color }) => h('label', {}, [
    h('input', {
      type: 'radio', name, value: id, checked: state[name] === id, onchange: () => {
        state[name] = id;
        onchange?.();
      },
    }),
    color && h('i', { style: `background:${color}` }),
    text,
  ])));

  const name = h('input', {
    id: 'vb-name', type: 'text', value: state.name || context.name, maxlength: 60, oninput: () => {
      state.name = name.value;
    },
  });

  show(
    context.isRepair ? heading(t('pair.repair.title'), t('pair.repair.text')) : heading(t('pair.finish.title'), t('pair.finish.text')),
    !context.isRepair && h('div', { class: 'vb-preview' }, preview),
    state.newKeys.map(keyNotice),
    form([
      !context.isRepair && [
        h('div', { class: 'vb-field' }, h('label', { for: 'vb-name' }, t('pair.finish.name')), name),
        h('div', { class: 'vb-field' }, h('label', {}, t('pair.finish.color')), choice('boardColor', [
          { id: 'black', text: t('pair.finish.black'), color: '#1b1c1e' },
          { id: 'white', text: t('pair.finish.white'), color: '#ffffff' },
        ], drawPreview)),
        context.model === 'flagship' && h('div', { class: 'vb-field' }, [
          h('label', {}, t('pair.finish.flap')),
          choice('specialFlap', [
            { id: 'degree', text: `° ${t('pair.finish.degree')}` },
            { id: 'heart', text: `♥ ${t('pair.finish.heart')}` },
          ], drawPreview),
          h('small', {}, t('pair.finish.flap_hint')),
        ]),
      ],
      h('div', { class: 'vb-section' }, [
        h('p', {}, h('strong', {}, t('pair.finish.connections'))),
        card('local', hasLocal, localDetails, setUpLocal),
        card('cloud', context.hasCloud, t('pair.finish.connected'), showCloud),
        isBoth && h('div', { class: 'vb-field' }, [
          h('label', {}, t('pair.finish.preferred')),
          choice('connection', [
            { id: 'local', text: t('pair.choose.local') },
            { id: 'cloud', text: t('pair.choose.cloud') },
          ]),
          h('small', {}, t('pair.finish.preferred_hint')),
        ]),
      ]),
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
  );
  if (!context.isRepair) drawPreview();
}

async function start() {
  Homey.setTitle?.(t('pair.title'));
  show(h('p', { class: 'vb-busy' }, t('pair.busy')));
  try {
    state.context = await ask('context');
    if (state.context.isRepair) showFinish();
    else showChoice();
  } catch (error) {
    show(h('div', { class: 'vb-error', role: 'alert' }, error.message), button(t('pair.retry'), start));
  }
}

start();
