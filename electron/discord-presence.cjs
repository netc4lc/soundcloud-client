const net = require('node:net');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const HANDSHAKE = 0;
const FRAME = 1;
const CLOSE = 2;
const PING = 3;
const PONG = 4;

function socketPaths() {
  const pipes = Array.from({ length: 10 }, (_, index) => `discord-ipc-${index}`);
  if (process.platform === 'win32') return pipes.map((pipe) => `\\\\?\\pipe\\${pipe}`);

  const { XDG_RUNTIME_DIR, TMPDIR, TMP, TEMP } = process.env;
  const directories = [...new Set([XDG_RUNTIME_DIR, TMPDIR, TMP, TEMP, '/tmp'].filter(Boolean))];
  if (process.platform === 'linux') {
    const runtime = directories[0];
    directories.push(path.join(runtime, 'snap.discord'));
    for (const app of ['com.discordapp.Discord', 'com.discordapp.DiscordPTB', 'com.discordapp.DiscordCanary']) {
      directories.push(path.join(runtime, 'app', app));
    }
  }
  return directories.flatMap((directory) => pipes.map((pipe) => path.join(directory, pipe)));
}

function writeFrame(socket, opcode, body) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode);
  header.writeUInt32LE(body.length, 4);
  socket.write(Buffer.concat([header, body]));
}

function writeJson(socket, opcode, data) {
  writeFrame(socket, opcode, Buffer.from(JSON.stringify(data)));
}

function writeActivity(socket, activity) {
  writeJson(socket, FRAME, {
    cmd: 'SET_ACTIVITY',
    args: { pid: process.pid, activity },
    nonce: randomUUID(),
  });
}

function createDiscordPresence(applicationId) {
  const configured = typeof applicationId === 'string' && /^\d{17,20}$/.test(applicationId);
  let activity = null;
  let socket;
  let ready = false;
  let retry;

  function disconnect() {
    clearTimeout(retry);
    retry = undefined;
    const previous = socket;
    socket = undefined;
    if (previous) {
      if (ready && previous.writable) {
        writeActivity(previous, null);
        previous.destroySoon();
      } else {
        previous.destroy();
      }
    }
    ready = false;
  }

  function connect(paths = socketPaths(), index = 0) {
    if (!activity || socket || retry) return;
    if (index >= paths.length) {
      retry = setTimeout(() => {
        retry = undefined;
        connect();
      }, 15_000);
      return;
    }

    const connection = net.createConnection(paths[index]);
    socket = connection;
    let pending = Buffer.alloc(0);
    const handshakeTimeout = setTimeout(() => connection.destroy(), 3000);
    connection.on('error', () => connection.destroy());
    connection.on('close', () => {
      clearTimeout(handshakeTimeout);
      if (socket !== connection) return;
      socket = undefined;
      const wasReady = ready;
      ready = false;
      connect(wasReady ? [] : paths, index + 1);
    });
    connection.on('connect', () => {
      writeJson(connection, HANDSHAKE, { v: 1, client_id: applicationId });
    });
    connection.on('data', (chunk) => {
      if (socket !== connection) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= 8) {
        const opcode = pending.readUInt32LE();
        const length = pending.readUInt32LE(4);
        if (length > 1024 * 1024 || opcode === CLOSE) {
          connection.destroy();
          return;
        }
        if (pending.length < length + 8) return;
        const body = pending.subarray(8, length + 8);
        pending = pending.subarray(length + 8);
        if (opcode === PING) {
          writeFrame(connection, PONG, body);
        } else if (opcode === FRAME && !ready) {
          let message;
          try {
            message = JSON.parse(body.toString());
          } catch {
            connection.destroy();
            return;
          }
          if (message?.cmd === 'DISPATCH' && message.evt === 'READY') {
            clearTimeout(handshakeTimeout);
            ready = true;
            if (activity) writeActivity(connection, activity);
          }
        }
      }
    });
  }

  return {
    update(nextActivity) {
      if (!configured) return;
      activity = nextActivity;
      if (ready && socket?.writable) {
        writeActivity(socket, activity);
      } else if (!activity) {
        disconnect();
      } else {
        connect();
      }
    },
    stop() {
      activity = null;
      disconnect();
    },
  };
}

function httpsUrl(value, host) {
  if (typeof value !== 'string' || value.length > 512) return;
  try {
    const url = new URL(value);
    if (url.origin === `https://${host}` && !url.username && !url.password && !url.search && !url.hash) {
      return url;
    }
  } catch {}
}

function buildDiscordActivity(track) {
  if (typeof track?.title !== 'string' || typeof track.artist !== 'string') return null;
  const activity = {
    type: 2,
    details: Array.from(track.title.trim()).slice(0, 128).join('') || 'SoundCloud',
    state: Array.from(track.artist.trim()).slice(0, 128).join('') || 'SoundCloud',
  };
  if (Number.isSafeInteger(track.start) && Number.isSafeInteger(track.end) && track.end > track.start) {
    activity.timestamps = { start: track.start, end: track.end };
  }
  const artwork = httpsUrl(track.artwork, 'i1.sndcdn.com');
  if (artwork) activity.assets = { large_image: artwork.href };
  const permalink = httpsUrl(track.permalink, 'soundcloud.com');
  if (permalink && /^\/[^/]+\/[^/]+\/?$/.test(permalink.pathname)) {
    activity.buttons = [{ label: 'SoundCloud', url: permalink.href }];
  }
  return activity;
}

module.exports = { createDiscordPresence, buildDiscordActivity };
