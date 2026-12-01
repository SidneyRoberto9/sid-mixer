# sid-mixer

Voicemeeter-style audio routing for GNOME, built on PipeWire.

[![CI](https://github.com/SidneyRoberto9/sid-mixer/actions/workflows/ci.yml/badge.svg)](https://github.com/SidneyRoberto9/sid-mixer/actions/workflows/ci.yml)
[![License: GPL-2.0-or-later](https://img.shields.io/badge/license-GPL--2.0--or--later-blue.svg)](LICENSE)

![The sid-mixer window on a GNOME desktop, with the top-bar popover open](docs/screenshots/desktop.png)

- **Route any app or microphone to any output.** One click per strip: A1, A2 for speakers and headphones, B1, B2 for virtual buses.
- **Play on several outputs at once.** Bluetooth stays in sync: the delay for the faster output is suggested from the latency PipeWire reports.
- **Virtual buses show up as microphones** for Discord, OBS, Meet and any other app that records.
- **Lives in the GNOME top bar.** A popover for quick volume and routing, the full mixer window one click away.
- **Becomes GNOME's default output and microphone,** and can start with your session.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/mixer.png" width="420" alt="The mixer window: sources with faders and level meters on the left, buses on the right"><br><sub>Mixer window</sub></td>
    <td align="center"><img src="docs/screenshots/popover.png" width="260" alt="The top-bar popover with volume sliders and routing buttons"><br><sub>Top-bar popover</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/menu.png" width="420" alt="The bus menu: rename, change output, pin to the panel, adjust delay, remove"><br><sub>Bus menu</sub></td>
    <td align="center"><img src="docs/screenshots/delay.png" width="420" alt="The delay dialog with the value PipeWire suggests for synced Bluetooth playback"><br><sub>Delay from reported latency</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/new-bus.png" width="420" alt="The new bus dialog: physical or virtual, output device and optional alias"><br><sub>New bus</sub></td>
    <td align="center"><img src="docs/screenshots/preferences.png" width="420" alt="Preferences: default output, default microphone, start with the session, hidden strips"><br><sub>Preferences</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/narrow.png" width="420" alt="The mixer window at a narrow width, with the buses collapsed into a rail"><br><sub>Narrow window</sub></td>
    <td></td>
  </tr>
</table>

The interface is in Brazilian Portuguese.

## Install

```bash
git clone https://github.com/SidneyRoberto9/sid-mixer
cd sid-mixer
./install.sh
```

The script installs for your user (no root), builds the project, starts the `sid-mixerd` service and tells you what is missing. On Wayland, log out and back in once so GNOME Shell loads the extension.

## Requirements

- GNOME Shell 46
- PipeWire 1.0 or newer with WirePlumber
- GJS, GTK 4 and libadwaita
- GStreamer with the `pipewiresrc` and `level` elements (`gstreamer1.0-pipewire` and `gstreamer1.0-plugins-good` on Debian and Ubuntu)
- Node.js 20 or newer to build
- JetBrains Mono (optional; the interface falls back to the system monospace font)

## Uninstall

```bash
./uninstall.sh           # removes the app, the extension and the service, keeps your buses and routes
./uninstall.sh --purge   # also deletes the saved buses, routes and aliases
```

## How it works

`sid-mixerd`, a systemd user service, does all the PipeWire work through the official command-line tools: every bus is a `pw-loopback` sink, every route a `pw-link` link. The mixer window (GTK 4 and libadwaita) and the GNOME Shell extension are thin clients that talk to it over D-Bus. The routing idea comes from Voicemeeter Banana.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[GPL-2.0-or-later](LICENSE)
