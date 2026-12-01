# Security Policy

## Supported versions

Only the latest release of sid-mixer receives security fixes. If you are on an older version, update first and check whether the problem is still there.

## Reporting a vulnerability

Please report vulnerabilities privately, not in a public issue.

Use GitHub private vulnerability reporting: open the [Security tab](https://github.com/SidneyRoberto9/sid-mixer/security) of the repository and choose "Report a vulnerability", or go straight to [the advisory form](https://github.com/SidneyRoberto9/sid-mixer/security/advisories/new).

Please include:

- what the problem is and what an attacker could do with it,
- the steps to reproduce it, with the sid-mixer version, GNOME Shell version and PipeWire version,
- a proof of concept or logs if you have them (`journalctl --user -u sid-mixerd -n 100`).

You will get a reply on the advisory thread. Once a fix is released, the advisory is published and you are credited, unless you prefer to stay anonymous.

## Scope

sid-mixer runs entirely as your own user: a systemd user service (`sid-mixerd`), a GTK window and a GNOME Shell extension that talk over the session D-Bus. It does not listen on the network and needs no root access. Reports about how it spawns the PipeWire tools, handles device or application names, writes `~/.config/sid-mixer`, or exposes its D-Bus interface are in scope.
