<a id="soryos"></a>
<p align="center">
  <a href="#soryos">
    <img src="docs/brand/png/logo-horizontal-light-800.png#gh-light-mode-only" alt="SoryOS" width="360">
    <img src="docs/brand/png/logo-horizontal-dark-800.png#gh-dark-mode-only" alt="SoryOS" width="360">
  </a>
</p>

<h3 align="center">The free, fast and secure Linux desktop.</h3>

<p align="center">
  <a href="#soryos"><b>SoryOS</b></a> ·
  <a href="#get-soryos">Current build</a> ·
  <a href="docs/README.md">Documentation</a>
</p>

SoryOS is a free GNU/Linux distribution fork based on Debian, with its own desktop environment:
a display server and Wayland compositor written in C, its own interface engine, and native apps
made to feel calm, clear and private. It runs on 64-bit PCs and on the Raspberry Pi 5, and the
Linux apps you already use (Chromium, Firefox, GTK and Qt apps) run alongside the native ones. The machines it has
been reported on (22 so far: 14 with Intel graphics, 4 with AMD, none with NVIDIA yet) are listed in
[`docs/HARDWARE-REPORT.md`](docs/HARDWARE-REPORT.md).

<p align="center">
  <img src="docs/screenshots/desktop-overview-light.png#gh-light-mode-only" alt="The SoryOS desktop" width="860">
  <img src="docs/screenshots/desktop-overview-dark.png#gh-dark-mode-only" alt="The SoryOS desktop in dark mode" width="860">
</p>

## Everything you need. Nothing you don't.

| | |
|---|---|
| **[A desktop of its own](docs/ARCHITECTURE.md)** | Its own display server and Wayland compositor in C and its own interface engine, on a solid Debian base. Smooth on 64-bit PCs (amd64; [what it has been run on](docs/HARDWARE-REPORT.md)), and light enough for the Raspberry Pi 5 (arm64). |
| **[Private by design](docs/PRIVACY.md)** | Installable SoryOS apps run isolated and ask before using your camera, microphone, files or network. You decide. |
| **[A firewall you can see](docs/FIREWALL.md)** | Watch every connection on a live world map, then allow or block it per app, by domain, address or network, and restrict camera, microphone, files and more. Subscribe to public blocklists of ads, trackers and malware, or deny everything a rule doesn't allow. |
| **[Passwords built in](docs/PASSWORDS.md)** | A vault for passwords, 2FA codes and cards that unlocks with a password or a USB key. |
| **[Mail, Calendar, Contacts](docs/MAIL.md)** | Native apps for your accounts, with remote images blocked until you say so. |
| **[SoryOS Web Runtime](docs/WEBAPPS.md)** | Web apps installed as SoryOS apps, with their own window, Dock icon and unread count. Each app and each profile runs in its own sandboxed process, and the Store offers a catalog of 37. |
| **[Your Linux apps too](docs/WAYLAND.md)** | Chromium, Firefox and GTK apps fit right in, with the same window frame and dark mode. |
| **AI apps in the Store** | A curated catalog: Claude Code, Claude Desktop, Visual Studio Code, Cursor, Codex CLI, goose, opencode, and llama.cpp and whisper.cpp to run models on your own computer, each from a pinned, verified source. The Store downloads over HTTPS. |
| **System Information** | Every piece of hardware and what SoryOS makes of it, a report you can read before you copy it, and checks that try SoryOS's security claims on your own computer. A Performance tab runs LordBench: quick and full tests shown against reference machines, never as one score. [`docs/HARDWARE-REPORT.md`](docs/HARDWARE-REPORT.md) describes the hardware reports in this source tree. |
| **Cleaner** | See what uses the disk and remove what can safely go. A scan only reads, and nothing changes until you review and confirm a plan. |
| **Remote Desk** | One app for RDP and VNC, drawn by SoryOS itself, with no client window or toolkit. Files connects to servers too: SMB, NFS, SFTP, FTP and WebDAV open as folders. |
| **Moving wallpapers** | Short loops behind the desktop and the login screen, for a compatible GPU with hardware decoding, with no software mode. They pause when nobody sees them. |
| **Disk Formats** | One Store item opens NTFS, exFAT, FAT, HFS+ and APFS volumes on the desktop, with every driver's license and source shown first. HFS+ and APFS are read-only. |

Measured, not promised: on the final ISO test before the first release (a 0.7.0 build, 2026-10-18) the
whole system idled at **465–487 MB of RAM**, of which `lord-server` (the display server with the whole
desktop) was **32–36 MB**, and booted in about **16 s** (see [`docs/ISO.md`](docs/ISO.md), "Final ISO
test"). The released 0.8.5-beta, updated in place on a VMware VM with GPU composition, used **592 MB** for
the whole system about five minutes after sign-in and showed its first frame **7.4 s** after the kernel
started ([`results/0.8.5-beta/vmware-fusion`](results/0.8.5-beta/vmware-fusion)). What is isolated today, exactly, is in
[`docs/PRIVACY.md`](docs/PRIVACY.md).

## Get SoryOS

The current SoryOS beta is **0.8.10.4**, matching `package.json`. It is published as a signed `lordos` `.deb` package (no ISO or AI model package built for this version). Public download links for this fork will be added when they are available. See [`docs/ISO.md`](docs/ISO.md) to build an image and [`docs/SIGNING.md`](docs/SIGNING.md) for the inherited signing design.

Status: **beta**. See [`CHANGELOG.md`](CHANGELOG.md) and [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Documentation

- [`docs/README.md`](docs/README.md): the index of every document.
- [The paper](docs/PAPER.md): vision, architecture,
  security model, performance and roadmap, with links to the source files.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): components, processes and dependencies.

## Repository map

- `server/`: `lord-server` (display server and Wayland compositor: DRM/KMS and evdev straight
  from the kernel, without X11, libdrm or libinput) plus `lord-sessiond`, `lord-netd`,
  `lord-netperm`, `lord-fand` and the sandboxed helpers (`lord-media`, `lord-doc`, `lord-vault`,
  `lord-maild`, `lord-fetch`, `lord-tls`, `lord-clean`, `lord-lan`, `lord-rdesk`, `lord-screencast`,
  `lord-tts`, `lord-ocr`, `lord-sftp`, `lord-sql`, and LordBench's `lord-bench`), and `lord-web`, the
  SoryOS Web Runtime, one process per web app and profile inside WebKit's own sandbox.
- `runtime/`: `@lordos/runtime`, the React renderer for lord-server.
- `sdk/`: `@lordos/sdk`, the API for themes and apps.
- `apps/`: the native apps. See [`apps/README.md`](apps/README.md).
- `themes/`: complete desktops in React, swappable live. See [`themes/README.md`](themes/README.md).
- `assets/`: fonts, icons, branding and UI text per language.
- `tools/`: ISO and Raspberry Pi image builders, the Debian installer, release signing, the website.
- `web/`: the project website source (public URL to be configured for this fork).
- `third_party/`: QuickJS, stb, Monocypher and word lists, vendored (see [`THIRD_PARTY.md`](THIRD_PARTY.md)).

## Building from source

On the development machine (needs Node.js):

```sh
npm install && npm run build        # bundles every theme with the SDK and the apps
```

On Debian 13 (see [`docs/VM-SETUP.md`](docs/VM-SETUP.md) for the full list of packages):

```sh
make -C server -j4 && make -C server test
```

Images: [`docs/ISO.md`](docs/ISO.md) (PC) and [`docs/RASPBERRY.md`](docs/RASPBERRY.md) (Raspberry Pi 5).

## Contributing and security

- [`CONTRIBUTING.md`](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md).
- Found a vulnerability? Please read [`SECURITY.md`](SECURITY.md) and don't open a public issue.
- Bugs and ideas: open an issue or pull request in the repository hosting this fork.

## License

MIT for the project's code (see [`LICENSE`](LICENSE)). Each third-party component keeps its own
license (see [`THIRD_PARTY.md`](THIRD_PARTY.md) and [`docs/COMPLIANCE.md`](docs/COMPLIANCE.md)).
The SoryOS name and logo are the identity of this fork. Third-party names and marks remain with their respective owners.
