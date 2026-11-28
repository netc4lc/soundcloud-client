# SoundCloud Client

Desktop client for SoundCloud built with Electron, React, TypeScript, and Vite.

## Installation from Source

Requires [Node.js](https://nodejs.org/) (v20+) and Git.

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

## Building Binaries

```bash
# Linux (AppImage, deb)
npm run dist:linux

# Windows (NSIS installer, portable)
npm run dist

# macOS (dmg, zip)
npm run dist:mac
```

Compiled binaries are placed in `release/`. On Linux, run the AppImage with:

```bash
chmod +x release/SoundCloud-Desktop-1.0.9-x86_64.AppImage
./release/SoundCloud-Desktop-1.0.9-x86_64.AppImage
```

## Releases

Prebuilt packages for Windows, macOS, and Linux are available on the [Releases](https://github.com/netc4lc/soundcloud-client/releases) page.

## Updates

Starting with 1.0.8, the Windows Setup installer (NSIS) and a running Linux AppImage
in a writable directory check GitHub Releases and download updates automatically.
Open **Settings → Updates** to check immediately or restart into a downloaded update.
Downloaded updates also install when you quit the app.

Windows Portable, the unsigned macOS packages, the Debian package, and unpacked
builds can be updated from the release page. Install 1.0.8 once to enable automatic
updates on supported formats.
