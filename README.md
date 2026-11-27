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
chmod +x "release/SoundCloud Desktop-1.0.0.AppImage"
"./release/SoundCloud Desktop-1.0.0.AppImage" --no-sandbox
```

## Releases

Prebuilt packages for Windows, macOS, and Linux are available on the [Releases](https://github.com/netc4lc/soundcloud-client/releases) page.
