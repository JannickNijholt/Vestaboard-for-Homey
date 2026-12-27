# Vestaboard for Homey

[![Check](https://github.com/JannickNijholt/Vestaboard-for-Homey/actions/workflows/check.yml/badge.svg)](https://github.com/JannickNijholt/Vestaboard-for-Homey/actions/workflows/check.yml)

A [Homey](https://homey.app) app that puts messages on a [Vestaboard](https://www.vestaboard.com). It works with every model, over the local network and through the Vestaboard cloud. In English and Dutch.

This is an independent app. It isn't made by or affiliated with Vestaboard, Inc.

![The widget on a Homey dashboard: on the left the board with a text field, on the right writing on the board itself with the emoji button](.github/images/widget.png)

| Model | Size | Local network | Vestaboard cloud |
| --- | --- | --- | --- |
| Flagship, black or white | 22 × 6 | ✓ | ✓ |
| Note | 15 × 3 | ✓ | ✓ |
| Note Array, any arrangement of up to 24 Notes | 15 × 3 per Note | ✓ | ✓ |

A board can have both connections. Homey uses the one you prefer, and switches to the other one when it fails.

## Install

The app needs Homey Pro with version 12.3 or later.

Get the test version from the [Homey App Store](https://homey.app/a/com.jannicknijholt.vestaboard/test/). After that, add your board in the Homey app: **Devices → + → Vestaboard**.

To install it from this repository instead, you need [Node.js](https://nodejs.org) 22 or later on your computer:

```sh
npm install --global homey
homey login
homey app install
```

Run the last command in the folder of this repository.

Use `homey app run` instead to try the app and follow its log. It disappears from Homey again when you stop the command.

## Connect a board

You need one of these, or both:

- **Local network.** Request access at [vestaboard.com/local-api](https://www.vestaboard.com/local-api). You get an enablement token by email, for every board. Enter it when you add the board: Homey trades it for the key of the board, and shows you that key once. Keep it, as Vestaboard doesn't give it again. If you have a key already, enter that instead. For a Note Array, connect the Notes one by one.
- **Vestaboard cloud.** Sign in at [web.vestaboard.com](https://web.vestaboard.com), open the settings of your board, go to **API** and create a token. A Note Array has a token of its own.

To change a key or to add the other connection later, choose **Repair** at the device, and then **Change the connections**.

| | Local network | Vestaboard cloud |
| --- | --- | --- |
| Speed | Right away | Up to one message every 15 seconds; Homey keeps the latest one |
| Works without internet | Yes | No |
| Animations | All | All, but the board keeps the choice for other messages as well |
| An empty board | Yes | Almost: the cloud refuses an empty message, so one flap in the corner has the color of the board |

## What it does

**Flow cards**

- *When:* the message changed (also from elsewhere, with the text and a picture as tags), a temporary message ended, the connection was lost or restored.
- *And:* the board shows a text, is empty, shows a temporary message.
- *Then:* show a text, with a position or an animation, for a while, or urgently; show separate lines; show a design; show VBML or character codes; fill the board with a color; clear it; end a temporary message; save the board as a design; pause and resume the Vestaboard cloud; show a text on all boards.

**Temporary messages.** Afterwards the board shows what it said before. A new lasting message during a temporary one waits its turn. This survives a restart of Homey.

**Quiet hours.** The flaps are still during the hours you choose, and the latest message follows afterwards. Urgent messages do appear.

**Designs.** Draw boards in the settings of the app, or save what a board shows. Use them in Flows and in the widget.

**Writing on the board.** Tap a flap and type: the letters go exactly there, on top of what the board shows. Pick a color to draw, choose an emoji, erase what you don't want, and send it right away, for a while or to stay. There are two places for it:

- the widget on your dashboard: tap the board;
- the device: choose **Repair**. Homey doesn't let an app put a text field or a screen of its own on the page of a device, so this is the closest to it.

**Emoji.** The emoji button starts with what fits on a single flap: the heart of a Note or a newer Flagship, and the colors. It also puts smileys on the board as text, and has small drawings of colored flaps: a sun, a cake, a tree and more. Those are three flaps high, so they fit on every board. While you write on the board, an emoji from the keyboard of your phone works as well, if there is a drawing for it.

**Widget.** Shows the board on your dashboard with turning flaps. Besides writing on the board itself, you can type a message that is placed in the middle, choose a design, or clear the board.

**The message in Homey.** The device and the Flow tag *Message* have the words on the board. A drawing goes by the name of its design, or by its colors if you didn't save it. The tag *Message with lines* has the whole board, including the colored flaps.

**Adding boards.** Homey looks for boards by their name, by their MAC address, and by trying every address in its network. The view for adding a board closes when you leave the Homey app for a while, but what you set up is kept for an hour.

**Moving boards.** When the router gives a board another address, Homey finds it again.

## Writing messages

Text is placed in the middle, and wraps between words. This also works in a text field of a Flow card:

| Type | Result |
| --- | --- |
| `\|` | A new line |
| `{red}` `{orange}` `{yellow}` `{green}` `{blue}` `{violet}` `{white}` `{black}` | A colored flap; the emoji 🟥 🟧 🟨 🟩 🟦 🟪 ⬜ ⬛ work too |
| `{heart}` or ❤️ | A heart, on a Note and on newer Flagships |
| 🙂 😀 😉 🙁 👍 and other smileys | `:)` `:D` `;)` `:(` `+1`, as a board has no flaps with emoji |
| `{degree}` or ° | A degree sign, on older Flagships |
| `{fill}` | Space that pushes the rest of the line to the side: `Bus 5{fill}8:12` |
| `{63}` | The flap with this [character code](https://docs.vestaboard.com/docs/charactercodes) |

Letters with accents turn into letters the board has: `Één café` becomes `EEN CAFE`.

The card *Show code* takes [VBML](https://docs.vestaboard.com/docs/vbml) or an array of character codes.

## Privacy

Keys and tokens stay on your Homey. The app only talks to your boards and, if you use it, to `cloud.vestaboard.com`.

## Help and ideas

Something doesn't work, or you miss something? [Open an issue](https://github.com/JannickNijholt/Vestaboard-for-Homey/issues/new/choose), in English or Dutch. Never post a key or token there. For a security problem, see [SECURITY.md](SECURITY.md). To change the code yourself, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Develop

```sh
npm install
npm run check        # everything below
npm run build        # put the views together from src/
npm run lint
npm run typecheck
npm test             # library, and the whole app against a stand-in for Homey
npm run test:ui      # the views in a browser; once: npx playwright install chromium
npm run validate     # what the Homey App Store checks
```

- `lib/` has the code that knows nothing about Homey: characters, layout, VBML, connections, and `board-engine.js`, which decides what a board shows and when.
- `lib/homey/` connects that to Homey: devices, pairing, Flow cards and the API for the views.
- `src/` has the views. `npm run build` turns each into one HTML file, as Homey doesn't reliably load separate scripts there.
- `.homeycompose/` and the `*.compose.json` files make up `app.json`. Don't edit that one.
- `npm run build:assets` draws the icons and pictures. `node scripts/build-glyphs.js` draws the characters for the picture of the board. Both need the Inter font.
- `RANDOM_DAYS=5000 node --test test/*.random.test.js` puts the board engine through more random days: slow boards, lost answers, restarts and quiet hours.
- `npm run test:oracle` compares the layout with the one of Vestaboard itself, over the internet.
- TypeScript only checks the code. It is installed as `tsc`, because the Homey CLI wants to compile every app that has a dependency named `typescript`.

## License

[MIT](LICENSE). The characters in `lib/render/glyphs.json` are drawn with [Inter](https://rsms.me/inter/), copyright The Inter Project Authors, under the [SIL Open Font License 1.1](https://openfontlicense.org).

Vestaboard is a trademark of Vestaboard, Inc. Homey is a trademark of Athom B.V.
