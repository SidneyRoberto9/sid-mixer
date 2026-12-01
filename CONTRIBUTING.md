# Contributing to sid-mixer

Thanks for helping. Bug reports, feature ideas and pull requests are all welcome. By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## How it is built

Three GJS processes share one D-Bus interface (`io.github.sidneyroberto9.SidMixer`):

- `src/daemon/`: `sid-mixerd`, a systemd user service. It owns all PipeWire work through the official CLI tools (`pw-dump`, `pw-loopback`, `pw-link`, `wpctl`) and stores the config.
- `src/app/`: the GTK 4 + libadwaita mixer window.
- `src/extension/`: the GNOME Shell extension (top-bar icon and popover).
- `src/core/`: pure TypeScript with no `gi://` imports. All decision logic lives here and is unit-tested with `node --test`.

Both clients are thin: they render the state JSON that the daemon sends and call its methods. [DESIGN.md](DESIGN.md) holds the design decisions.

The target is GNOME Shell 46, GJS 1.80, PipeWire 1.0 with WirePlumber, and libadwaita 1.5.

## Development setup

You need Node.js 20 or newer (CI uses 24) and npm. This project uses npm only, so please do not add a `pnpm-lock.yaml`, `yarn.lock` or `bun.lockb`.

```bash
npm ci          # install dependencies
npm run build   # compile TypeScript to dist/ (never minified)
npm test        # build, then run the unit tests in tests/core
npm run check   # Biome lint and format check, must be clean
npm run format  # fix formatting
```

To run the program you also need `gjs`, the PipeWire tools and the GStreamer `pipewiresrc` and `level` elements. `./install.sh` lists what is missing.

### Running the UI without a real daemon

The fake daemon owns the D-Bus name, serves a fixture and fakes level meters, so you can work on the UI without touching your real audio setup:

```bash
npm run build
gjs -m dist/tests/fake-daemon.js tests/fixtures/state-default.json &
gjs -m dist/src/app/main.js
```

Other fixtures in `tests/fixtures/` cover the first run, no buses, PipeWire down, and many sources. Stop the fake daemon before starting the real one, since both want the same bus name.

### Testing the extension

GNOME Shell loads extensions from `~/.local/share/gnome-shell/extensions/sid-mixer@sidneyroberto9.github.io/`. `./install.sh` puts a build there. To try it without disturbing your session, use a nested Shell. It has its own session bus, so start the daemon (or the fake one) on that bus too:

```bash
dbus-run-session -- bash -c 'gjs -m dist/tests/fake-daemon.js tests/fixtures/state-default.json & exec gnome-shell --nested --wayland'
```

On Wayland a real session only picks up a new or changed extension after you log out and back in.

### Integration tests and screenshots

The scripts in `tests/integration/` need a real GNOME 46 desktop with PipeWire and the built `dist/`. They use a private session bus and a throw-away config, and they put your default output and microphone back when they finish:

- `smoke.sh` runs the real daemon against real PipeWire and checks buses, routes, delay and the clean shutdown.
- `ext-shot.sh <fixture.json> <out.png>` screenshots the extension popover in a headless Shell, with the fake daemon.
- `readme-shots.sh` regenerates the PNGs in `docs/screenshots/` from the real daemon with a demo setup. Machine-specific choices (analog sink, Bluetooth sink, microphone) are `SHOTS_SINK`, `SHOTS_BT_PATTERN` and `SHOTS_MIC_PATTERN`.

They run on the machine that has the desktop. To drive them from another machine, set `SID_MIXER_TEST_HOST` to that machine's ssh host. Nothing in the repository has a default for it:

```bash
H="${SID_MIXER_TEST_HOST:?set SID_MIXER_TEST_HOST to the ssh host of your GNOME 46 test desktop}"
npm run build
rsync -a --delete --exclude node_modules --exclude .git ./ "$H":sid-mixer-test/
ssh "$H" 'cd sid-mixer-test && bash tests/integration/smoke.sh'
```

### Installing your build

`./install.sh` installs the current `dist/` for your user (no root) and `./uninstall.sh` removes it. If `dist/` exists, the installer reuses it, so rebuild with `npm run build` first. Changes to `install.sh` and `uninstall.sh` must pass `bash -n` and `shellcheck`.

`npm run pack` builds the extension zip for extensions.gnome.org into `release/`.

## Code guidelines

- TypeScript with `strict` and `noUncheckedIndexedAccess`. Avoid `any`.
- Never build a shell string. Run subprocesses with an argv array (`Gio.Subprocess.new([...])`).
- New decision logic goes in `src/core/` with a test. Keep `gi://` imports out of it.
- Every PipeWire node the daemon creates has a `node.name` starting with `sid-mixer.`.
- The interface is in Brazilian Portuguese and follows the design in DESIGN.md. Code, comments, docs and commits are in English.
- Prefer the simplest thing that works. Do not add a dependency for something a few lines can do.
- Each source file is licensed `SPDX-License-Identifier: GPL-2.0-or-later`. By contributing you agree that your work is released under the same license (see [LICENSE](LICENSE)).

## Commits and pull requests

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, in the imperative mood, for example:

```
feat(app): add delay dialog with PipeWire suggestion
fix(daemon): restart the loopback when a Bluetooth device reconnects
docs: explain the nested Shell setup
```

Common types are `feat`, `fix`, `docs`, `refactor`, `test`, `build`, `ci` and `chore`. Common scopes are `core`, `daemon`, `app`, `extension`, `install` and `ci`.

Before you open a pull request:

1. Open an issue first for anything big, so we can agree on the approach.
2. Keep it focused: one change per pull request.
3. Make sure `npm run check` and `npm test` pass. CI runs both, plus `shellcheck` on the install scripts.
4. Say how you tested it, including your GNOME Shell and PipeWire versions. Daemon changes need a check on real devices, Bluetooth ones in particular.
5. Add screenshots for any UI change.
6. Do not commit `dist/`, `release/` or `node_modules/`.
