# Contributing

Reports, ideas and pull requests are welcome, in English or Dutch.

## Report a problem

[Open an issue](https://github.com/JannickNijholt/Vestaboard-for-Homey/issues/new/choose) and tell which board you have, how it is connected, and which versions of the app and of Homey you use.

**Never post an enablement token, a key of your board or a cloud token.** With the key of a board, anyone in your network can write on it. With a cloud token, anyone can from anywhere.

## Change the code

1. `npm install`, and once `npx playwright install chromium` for the tests of the views.
2. Make your change in `lib/`, `src/`, `.homeycompose/` or a `*.compose.json` file. `app.json` and the HTML files in `widgets/`, `settings/` and `.homeycompose/drivers/` are built from those, so don't edit them by hand.
3. Add a test. The tests use a stand-in for Homey and for the boards, so you don't need a Homey or a Vestaboard.
4. Run `npm run check`. It has to pass, and so do the checks on GitHub.

Texts for users go in both `locales/en.json` and `locales/nl.json`. If you don't speak one of the languages, say so in the pull request.

What each folder is for is in the [README](README.md#develop).
