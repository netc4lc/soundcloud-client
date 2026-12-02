# SoundCloud Client

Desktop client for SoundCloud built with Electron, React, TypeScript, and Vite.

## Installation from Source

Requires [Node.js](https://nodejs.org/) (v22.12+) and Git.

```bash
git clone https://github.com/netc4lc/soundcloud-client.git
cd soundcloud-client
npm install
```

## Running

```bash
npm run start
```

For development with hot-reload:

```bash
npm run dev
```

## Discord Rich Presence

SoundCloud Desktop connects to the running Discord desktop app automatically during playback.
Enable activity sharing in Discord to display your current track. Turn this off in
**Settings → Discord**.

Desktop builds include the project's Application ID. To use a different Discord application in
your own build, copy its Application ID from the
[Discord Developer Portal](https://discord.com/developers/applications) and run the following
command before building.

```bash
npm run discord:configure -- YOUR_APPLICATION_ID
```

## Desktop Packages

| Platform | Architectures | Packages |
| --- | --- | --- |
| Windows | x64 and ARM64 | One NSIS installer for both architectures and one Portable executable per architecture |
| macOS | Intel and Apple Silicon | Universal DMG and ZIP |
| Linux | x86-64 and ARM64 | AppImage and Debian package for each architecture |

The current Electron runtime requires macOS 13 (Ventura) or later and is available only
for 64-bit x64 and ARM64. [Electron platform requirements](https://www.electronjs.org/blog/electron-44-0)

Use the commands on the corresponding operating system to build release packages. The
macOS universal binary and packaging tools require macOS. Output goes to `release/`.

```bash
npm run dist:win
npm run dist:mac
npm run dist:linux
```

`npm run dist` builds the configured targets for the current platform. Pick the package
that matches your CPU when there is a separate file for each architecture. On Linux,
mark the AppImage executable before launching it. The Debian package can be installed
with `apt install ./<package>.deb`. The floating player uses the compositor's window
dragging on Wayland, where apps cannot position their own windows.

Prebuilt packages are available on the [GitHub Releases page](https://github.com/netc4lc/soundcloud-client/releases).

## Updates and Signing

Installed Windows builds and AppImages in writable directories check for updates in
**Settings → Updates**. macOS auto-updates require an app signed with a Developer ID
Application certificate. The ZIP is used by the updater, and the DMG is for installation.
Use the release page for Windows Portable, unsigned macOS builds, and Debian packages.

For signed CI builds, configure the GitHub Actions secrets `MAC_CSC_LINK`,
`MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`.
Windows signing uses `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`. Builds without a signing
identity may show SmartScreen or Gatekeeper prompts. Use `npm run dist:mac:adhoc`
for a macOS test package without a Developer ID certificate.

## Release Verification

`npm run test:network` runs the network and platform regression tests.
`npm run test:desktop` starts the locally built package and checks the renderer, player
overlay, network settings, update status, and downloads folder through Electron.
The release workflow runs the desktop smoke test on x64 and ARM64 for Windows and
Linux, and on Intel and Apple Silicon for macOS. Publishing is limited to version tags
after the build and smoke checks pass.
