# DESIGN.md · Whismur

> If this file and the code disagree, the code wins until the person decides. Note the conflict under Open questions.

## Product
Audio mixer for the Linux desktop (GNOME, PipeWire), inspired by the routing idea of Voicemeeter Banana.
It runs as a GNOME Shell extension with an icon in the top bar. Clicking the icon opens a compact popover
(master volumes and quick routing), and the popover has a button that opens the full mixer window.
Sources (physical devices, virtual devices and apps playing audio) are listed dynamically from PipeWire,
and each source can be routed to one or more buses that the user creates and removes.
Main job: send any source to any bus in one click, and see at a glance what is going where.

## Audience and voice
One technical user (the owner) on their own desktop: streaming, calls, music. Brazilian Portuguese labels,
short and direct; technical terms kept as they are (bus, dB, mute, PipeWire). Level meters use dBFS. Volume controls use GNOME percentages.

## Mood
Words: dark, precise, terminal-like (assumed, from the reference canvas).
Never like: hardware skeuomorphism (brushed metal, gloss, 3D knobs), a different colour per section, tiny text,
the dense fixed panel of Voicemeeter.

## Brand
Design system source: `src/tokens.json` (generates the GTK `@define-color` lines and fills the extension
stylesheet); the Doop canvas `VMfOKaN7Bp` guide mirrors it. 60-30-10 rule:
- 60% ground: `#0F1011` (ground) and `#16171A` (surface), a neutral graphite ramp.
- 30% structure: `#1F2125` (surface-2), `#2B2E33` (lines), `#A2A6AD` (secondary text), `#E8E9EB` (ink).
- 10% accent: `#A970FF`, only on active state: an active route (lit key: `#2A2142` fill, accent border and text),
  the primary action, selection, focus.
- Level meter: `#5FC98A` ok up to -6 dB, `#E6D05C` warn from -6 to 0, `#EE6A5F` clip / danger.
- Font: JetBrains Mono for everything, weights 400 and 600. Radius 6px controls, 12px strips/cards/menus/dialogs,
  3px meter and fader tracks. Spacing scale 4/8/12/16/24/32.
No logo yet.

## References
- Voicemeeter Banana — take: the idea of routing a source to buses (A/B buttons); avoid: its fixed layout,
  skeuomorphic look, mixed section colours and small text.
- Doop canvas `OzpoiaoMas` — take: mono type, flat surfaces; avoid: its purple-tinted surfaces and text (replaced by graphite on 2026-12-01).

## Constraints
- Two surfaces: GNOME top-bar popover (about 400px wide, follows GNOME Shell popover conventions) and a
  resizable desktop window (designed at 1280×800).
- Dynamic content: any number of sources and buses; the layout must hold 1 source and 20 sources,
  1 bus and 8 buses, and long device names.
- Dark theme only (assumed).
- Keyboard reachable controls; contrast WCAG AA on ink and secondary text.
- Motion only for level meters (live) and state changes.
- Icons: one outline set (assumed).

## Decisions log
- 2026-12-01 — Top-bar popover plus a full mixer window — the popover gives quick control, the window has room for the matrix.
- 2026-12-01 — Fully dynamic sources and buses — PipeWire exposes devices and apps dynamically; a fixed 3+2 / A1-A3 B1-B2 layout would hide most of them.
- 2026-12-01 — From Voicemeeter, only the routing idea — its look and fixed layout are what to avoid.
- 2026-12-01 — Colours from the Monitor Claude canvas, 60-30-10 — the person asked for these colours and this rule.
- 2026-12-01 — Design lives in Doop canvas `VMfOKaN7Bp` (Whismur · Mixer de áudio GNOME); tokens there are the source of truth.
- 2026-12-01 — warn is yellow `#F2C46D`, not the source lilac `#C9A2FF` — a lilac warning on the VU would blur into the purple accent (approved).
- 2026-12-01 — Components in Doop: Icon, RouteToggle, IconButton, Button, Meter, Fader, Strip, PopoverRow — one Strip with role=source|bus instead of two strip components, since buses and sources share fader, mute and name.
- 2026-12-01 — Strip content width 136px (160px total) — at 112px the device detail ("USB · entrada") was cut.
- 2026-12-01 — Window: sources as vertical strips grouped "entradas | apps" in one scrolling row; buses in a fixed 400px right sidebar as horizontal rows — vertical bus strips next to sources left room for only ~3 sources at 1280px.
- 2026-12-01 — Vertical fader/VU 280px tall (was 180px) — more precision and the window had empty space below the strips.
- 2026-12-01 — Panel icon changes state: pink mic-off when the default mic is muted, pink alert when PipeWire is down — mute is visible without opening.
- 2026-12-01 — Removing a bus asks for confirmation (dialog listing the routes that will be cut), not undo — person's choice; Button gained tone=danger for it.
- 2026-12-01 — Popover shows pinned items; with none pinned it falls back to default output + input plus a hint — never empty.
- 2026-12-01 — New components: TextField, Select, EmptyState, Dialog, PanelIcon, TopBar, Popover, WindowHeader, InlineError; Icon gained micoff, chevron, alert, sliders, x, trash; tokens --color-shell and --color-desktop (context only).
- 2026-12-01 — Multi-output: one source can play on several buses at once (A1+A2+A3). A "Som do sistema" strip (first in entradas, and first row of the popover) carries everything that uses the GNOME default output — so notifications and unrouted apps also go to several outputs without routing each app.
- 2026-12-01 — OS integration (person's choice): Whismur registers as GNOME default output and default microphone (a chosen virtual bus), and can start with the session. Not chosen for now: volume keys and "follow GNOME's output choice".
- 2026-12-01 — Per-bus delay in ms (0–1000, step 10) with a suggestion when Bluetooth is detected. The delay goes on the faster outputs so they wait for the slowest one; a test beep plays on all outputs.
- 2026-12-01 — "Whismur is not the default output" is a whole-app warning, so it is a banner under the window header, not a notice inside the strip.
- 2026-12-01 — Strip menu ···: source = Renomear, Fixar no painel, Trocar dispositivo, Lembrar rotas (apps), Ocultar; bus = Renomear, Trocar saída, Fixar no painel, Ajustar atraso, Remover (danger, last). Disabled items say why on the right. Hidden strips come back from Preferências.
- 2026-12-01 — New components: Menu, MenuItem, Toggle, Stepper; InlineError gained tone=warn and an action slot; WindowHeader gained a settings button; Icon gained settings, check, bluetooth, system.
- 2026-12-01 — Delay suggestion comes only from the latency PipeWire reports per output (difference to the slowest, rounded to 10 ms). If PipeWire reports none, no suggestion is shown; the person tunes by ear with the test beep. The app never estimates.
- 2026-12-01 — Reorder by dragging with animation: grab the strip header; lift 120 ms (shadow, accent border), neighbours slide 160 ms, drop 120 ms; Esc cancels; strips stay within their group (entradas / apps); buses reorder vertically; Alt+arrows from the keyboard with a screen-reader announcement; no sliding under GNOME's reduce-animation. Order is saved and shared with the popover.
- 2026-12-01 — Guide boards (Fundação, Componentes) updated with every component added after v0, plus the drag motion values.
- 2026-12-01 — Older screens (1.1 popover, 2.1 window default and "many") now show the Som do sistema row/strip; B2 is labelled as GNOME's default microphone.
- 2026-12-01 — 2.9: Rename (source name is local to Whismur; bus code never changes, alias must be unique), Change output/device (live PipeWire list, free first, taken/off disabled with the reason; keeps routes and delay), Tooltip with full name + PipeWire id after 500 ms.
- 2026-12-01 — 2.10: below 1100 px the bus sidebar collapses to a 72 px rail (BusRailItem: code + mini VU; click opens the full sidebar as an overlay); window minimum 640×600. Bluetooth falling to call profile (A2DP→HFP) gets a warning on that bus offering another mic. Sample-rate mismatch is info only (PipeWire resamples). First run offers "Criar A1 com <saída atual>", which also makes Whismur the default output and routes Som do sistema → A1.
- 2026-12-01 — Clickable prototype on page "Telas" (start: 1.1 popover): Abrir mixer → window; gear → Preferências; Novo barramento → dialog; A1 ··· → menu → Ajustar atraso; B2 ··· → menu → Remover; Esc closes overlays; window ✕ goes back. Modals live on page "Protótipo · modais".
- 2026-12-01 — Screens on Doop page "Telas": 1.1 popover (default, first time, PipeWire down, states sheet), 2.1 window (default, no buses, many, PipeWire down, states sheet), 2.2 new-bus dialog states, 2.3 remove confirmation.
- 2026-12-01 — GNOME's volume keys and Settings move Som do sistema (it is the default output) and its fader follows them: the daemon adopts that node's volume and mute into the config and pushes the saved ones only to a new node or after a change made in whismur. Volume keys driving a bus stays declined.
- 2026-12-01 — The test beep plays into every connected physical bus (its `whismur.<A*>` sink), so delay and bus volume are heard; the default output is only taken while at least one physical bus is connected.
- 2026-12-01 — Pointer cursor on every clickable control, grab/grabbing on faders and drag handles, not-allowed on disabled ones. GTK sets it per widget (`set_cursor_from_name`, one helper in `src/app/widgets/ui.ts`) because GTK CSS has no `cursor` property; the Shell popover sets it with `global.display.set_cursor` on enter/leave (hand only: `Meta.Cursor` has no grab in Shell 46).
- 2026-12-01 — Level meters no longer light GNOME's microphone-in-use indicator: the daemon's meter streams carry `application.id=org.gnome.VolumeControl` (in stream-properties and client-properties), the id GNOME Shell's own volume.js skips for its level meters. Real app microphone use still shows the indicator. This resolves the earlier open question (`node.passive` and `stream.monitor` had no effect).
- 2026-12-01 — Microfone principal (person's decision): the GNOME default microphone, what Discord and Meet record from, can be a physical mic or a virtual bus (before: only a virtual bus). It is chosen from the ··· menu of a mic strip or a virtual bus ("Usar como microfone principal", shown as "Microfone principal" with a check when it already is), from the "Microfone principal · <atual>" row at the top of the popover's entrada section (the list opens inline, mics first, then virtual buses, an unplugged mic dimmed with "desconectado"), and from the Preferências select, which keeps the label "Microfone padrão do GNOME". Contract: `prefs.defaultMicBus` became `prefs.defaultMic` (a bus id or a mic source id; old files are migrated), `State.defaultMic` and `source.isDefaultMic` next to `bus.isDefaultMic`, D-Bus `SetDefaultMic(id)`. Stopping the daemon or removing the chosen bus hands the previous default back as before.
- 2026-12-01 — "principal" badge (new Doop component Badge, accent-soft background, accent text, 2px radius): on a mic strip it takes the place of the "mic" tag, because 112 px of content hold the icon and one pill, not icon + "principal" + "mic"; the strip does not grow and the faders stay aligned. On bus rows and popover rows it sits right after the name.
- 2026-12-01 — dB readouts show the sign: `+6.0 dB`, `0.0 dB`, `-0.5 dB`, `-∞ dB`, from one formatter in `src/core/format.ts` shared by the window and the popover (the extension directory is isolated, so the build copies the compiled file into it).
- 2026-12-01 — Strip name block has a fixed height (two lines, then the detail line, 4 px apart): with a 1-line or a 2-line name the detail, fader, dB, controls and routes line up across strips. Rhythm follows the Doop Strip: 12 px between header, name block, fader, controls and routes. The fader thumb travels from half a thumb in to half a thumb short of the end, so it stays inside the meter at +6 dB and at -∞ (it used to poke 6 px out); the Doop Fader component was changed the same way.
- 2026-12-01 — Unslop pass (Doop): surfaces and text went from purple-tinted to neutral graphite, so the accent `#A970FF` is the only purple and reads as "on"; the person rejected an amber accent and kept this purple. Active route is a lit key (accent-soft fill, accent border and text) instead of a solid block, since 30+ solid routes shouted. Level meter is green/yellow/red, each colour with a meaning. Strong weight 600.
- 2026-12-01 — Rounder corners as the default (person's request): 6px controls, 12px strips/cards/menus/dialogs, 3px tracks.
- 2026-12-01 — StripScroll: the window's horizontal scrollbar sits 12px under the strips (not at the window's bottom edge), 6px track that grows to 8px on hover, with "N faixas" hidden on the left and "+N faixas" on the right.
- 2026-12-01 — Exported to code: `src/tokens.json`, `src/app/style.base.css`, `src/extension/stylesheet.base.css`, the popover fader painting and the window's StripScroll.
- 2026-12-01 — Volume uses GNOME's integer percent scale from 0% to 150%. A hardware bus controls the device sink's own volume and mute. Its loopback sink stays at 100% and unmuted. External changes to the device are adopted into state and saved config.

## Open questions
- Per-source EQ, pan or effects (noise suppression for the mic)? Out of scope until asked.
- Volume keys controlling a bus, and A1 following the output chosen in GNOME Settings — declined for now.
- Light theme ever needed? (assumed no)
- Product name: "Whismur" (renamed from sid-mixer on 2026-12-01; a Pokémon name, like the owner's other personal projects). Identifiers use lowercase `whismur`, the daemon is `whismurd`.
