# Security

Did you find a way to read someone's keys, or to write on a board without permission? Please [report it privately](https://github.com/JannickNijholt/Vestaboard-for-Homey/security/advisories/new), and not in a public issue. Only the latest version of the app gets fixes.

## What the app stores and sends

- The keys of your boards and the cloud tokens are stored on your Homey, with the device.
- The app talks to your boards in your own network, without encryption, as a Vestaboard has no other way.
- It talks to `cloud.vestaboard.com` over HTTPS, only for boards with a connection to the cloud.
- It sends nothing to the developer, and has no statistics or tracking.

If a key or token got out, create a new cloud token at [web.vestaboard.com](https://web.vestaboard.com), or ask Vestaboard for a new enablement token.
