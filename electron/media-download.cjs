const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { constants } = require('node:fs');
const { randomUUID } = require('node:crypto');

const MAX_BYTES = 512 * 1024 * 1024;

function isSoundCloudMedia(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      /(^|\.)(soundcloud\.com|soundcloud\.cloud|sndcdn\.com)$/.test(url.hostname);
  } catch {
    return false;
  }
}

const MEDIA_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Origin': 'https://soundcloud.com',
  'Referer': 'https://soundcloud.com/',
};

async function getMedia(fetch, initialUrl, signal, range) {
  let url = initialUrl;
  for (let hop = 0; hop < 6; hop++) {
    if (!isSoundCloudMedia(url)) throw new Error('Unsupported SoundCloud media URL');
    const headers = range ? { ...MEDIA_HEADERS, Range: `bytes=${range.start}-${range.end}` } : MEDIA_HEADERS;
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      redirect: 'manual',
      credentials: 'omit',
      headers,
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('Location');
      await response.body?.cancel();
      if (!location) throw new Error('Media redirect has no destination');
      url = new URL(location, url).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      const error = new Error(`Audio: HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (range && (response.status !== 206 ||
        !response.headers.get('Content-Range')?.startsWith(`bytes ${range.start}-${range.end}/`))) {
      await response.body?.cancel();
      throw new Error('Server rejected the requested audio range');
    }
    return { response, url };
  }
  throw new Error('Too many media redirects');
}

function attribute(line, name) {
  const list = line.slice(line.indexOf(':') + 1);
  const match = list.match(new RegExp(`(?:^|,)${name}=(?:"([^"]*)"|([^,]*))`));
  return match?.[1] ?? match?.[2];
}

function byteRange(value, start) {
  const match = /^(\d+)(?:@(\d+))?$/.exec(value);
  const length = Number(match?.[1]);
  const offset = match?.[2] === undefined ? start : Number(match[2]);
  const end = offset + length - 1;
  if (!match || !Number.isSafeInteger(end) || offset < 0 || length <= 0) {
    throw new Error('Invalid HLS byte range');
  }
  return { start: offset, end };
}

function parseManifest(body, url) {
  const lines = body.replace(/^\uFEFF/, '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new Error('Invalid HLS playlist');
  const variants = lines.flatMap((line, index) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return [];
    const next = lines[index + 1];
    if (!next || next.startsWith('#')) throw new Error('Invalid HLS variant');
    const group = attribute(line, 'AUDIO');
    const alternate = group && lines.find((entry) => entry.startsWith('#EXT-X-MEDIA:') &&
      attribute(entry, 'TYPE') === 'AUDIO' && attribute(entry, 'GROUP-ID') === group && attribute(entry, 'URI'));
    return [{
      url: new URL(alternate ? attribute(alternate, 'URI') : next, url).href,
      bandwidth: Number(attribute(line, 'BANDWIDTH')) || 0,
    }];
  });
  if (variants.length) {
    variants.sort((a, b) => b.bandwidth - a.bandwidth);
    return { variant: variants[0].url };
  }

  if (!lines.includes('#EXT-X-ENDLIST')) throw new Error('Only complete HLS recordings can be downloaded');
  const segments = [];
  let pendingRange;
  let previous;
  let init;
  let pendingSegment = false;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY:') && attribute(line, 'METHOD') !== 'NONE') {
      throw new Error('Encrypted HLS downloads are unsupported');
    }
    if (line === '#EXT-X-DISCONTINUITY' || line === '#EXT-X-GAP') throw new Error('This HLS recording cannot be joined safely');
    if (line.startsWith('#EXT-X-MAP:')) {
      const uri = attribute(line, 'URI');
      if (!uri || init || segments.length) throw new Error('Unsupported HLS initialization layout');
      const target = new URL(uri, url).href;
      const range = attribute(line, 'BYTERANGE');
      init = { url: target, range: range ? byteRange(range, NaN) : undefined };
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.slice('#EXT-X-BYTERANGE:'.length);
    } else if (line.startsWith('#EXTINF:')) {
      pendingSegment = true;
    } else if (!line.startsWith('#')) {
      if (!pendingSegment) throw new Error('HLS segment has no duration');
      const target = new URL(line, url).href;
      const offset = previous?.url === target && previous.range ? previous.range.end + 1 : NaN;
      const range = pendingRange ? byteRange(pendingRange, offset) : undefined;
      const segment = { url: target, range };
      segments.push(segment);
      previous = segment;
      pendingRange = undefined;
      pendingSegment = false;
    }
  }
  if (!segments.length || segments.length > 4000 || pendingSegment) throw new Error('Invalid HLS segment list');
  return { segments: init ? [init, ...segments] : segments, initialized: Boolean(init) };
}

function audioExtension(prefix, mimeType) {
  const type = (mimeType || '').toLowerCase().split(';')[0];
  if (prefix.subarray(4, 8).toString('ascii') === 'ftyp' || type === 'audio/mp4') return 'm4a';
  if (prefix.subarray(0, 4).toString('ascii') === 'OggS') return 'ogg';
  if (prefix.subarray(0, 4).toString('ascii') === 'fLaC') return 'flac';
  if (prefix[0] === 0x47 && prefix[188] === 0x47 || type === 'video/mp2t') return 'ts';
  if (type === 'audio/aac' || (prefix[0] === 0xff && (prefix[1] & 0xf6) === 0xf0)) return 'aac';
  if (type === 'audio/mpeg' || prefix.subarray(0, 3).toString('ascii') === 'ID3' ||
      (prefix[0] === 0xff && (prefix[1] & 0xe6) === 0xe2)) return 'mp3';
  throw new Error('Unrecognized audio format');
}

async function writeDownload({ fetch, readLimitedBody, url, hls, mimeType, chooseDestination }) {
  const signal = AbortSignal.timeout(10 * 60_000);
  let source = await getMedia(fetch, url, signal);
  let segments;
  let initialized = false;
  const contentType = source.response.headers.get('Content-Type') || '';
  if (hls || /(?:mpegurl|m3u8)/i.test(contentType) || /\.m3u8$/i.test(new URL(source.url).pathname)) {
    const visited = new Set();
    while (true) {
      if (visited.has(source.url) || visited.size >= 5) throw new Error('HLS variant loop');
      visited.add(source.url);
      const content = await readLimitedBody(source.response, 2 * 1024 * 1024);
      const manifest = parseManifest(content.toString('utf8'), source.url);
      if (manifest.segments) {
        segments = manifest.segments;
        initialized = manifest.initialized;
        const first = segments[0];
        source = await getMedia(fetch, first.url, signal, first.range);
        break;
      }
      source = await getMedia(fetch, manifest.variant, signal);
    }
  }

  const reader = source.response.body?.getReader();
  if (!reader) throw new Error('Audio response is empty');
  let first;
  let bytes = 0;
  let temporary;
  let file;
  try {
    first = await reader.read();
    if (first.done || !first.value.length) throw new Error('Audio response is empty');
    const extension = audioExtension(Buffer.from(first.value), initialized ? 'audio/mp4' :
      source.response.headers.get('Content-Type') || (segments ? undefined : mimeType));
    temporary = path.join(os.tmpdir(), `soundcloud-${randomUUID()}.part`);
    file = await fs.open(temporary, 'wx', 0o600);
    let segmentBytes = 0;
    const writeChunk = async (chunk) => {
      bytes += chunk.byteLength;
      segmentBytes += chunk.byteLength;
      if (bytes > MAX_BYTES) throw new Error('Audio exceeds download size limit');
      await file.writeFile(chunk);
    };
    const writeRest = async (stream) => {
      let chunk;
      while (!(chunk = await stream.read()).done) await writeChunk(chunk.value);
    };
    const verifyRange = (range) => {
      if (range && segmentBytes !== range.end - range.start + 1) throw new Error('Incomplete audio range');
    };
    await writeChunk(first.value);
    await writeRest(reader);
    verifyRange(segments?.[0].range);
    for (const segment of segments?.slice(1) || []) {
      segmentBytes = 0;
      const { response } = await getMedia(fetch, segment.url, signal, segment.range);
      const stream = response.body?.getReader();
      if (!stream) throw new Error('Empty HLS segment');
      try {
        await writeRest(stream);
      } finally {
        await stream.cancel().catch(() => {});
        stream.releaseLock();
      }
      verifyRange(segment.range);
      if (!segmentBytes) throw new Error('Empty HLS segment');
    }
    await file.close();
    file = undefined;
    const destination = await chooseDestination(extension);
    if (!destination) return { success: false, canceled: true };
    const staging = path.join(path.dirname(destination.file), `.${randomUUID()}.part`);
    try {
      await fs.copyFile(temporary, staging, constants.COPYFILE_EXCL);
      if (destination.overwrite) {
        await fs.rename(staging, destination.file);
        return { success: true, filePath: destination.file };
      }
      const ext = path.extname(destination.file);
      const name = destination.file.slice(0, -ext.length);
      for (let suffix = 0; suffix < 100; suffix++) {
        const candidate = suffix ? `${name} (${suffix})${ext}` : destination.file;
        try {
          try {
            await fs.link(staging, candidate);
          } catch (error) {
            if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV'].includes(error.code)) throw error;
            // FAT/exFAT and some network shares support exclusive copies but cannot create hard links.
            await fs.copyFile(staging, candidate, constants.COPYFILE_EXCL);
          }
          return { success: true, filePath: candidate };
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
        }
      }
      throw new Error('No available download filename');
    } finally {
      await fs.rm(staging, { force: true }).catch(() => {});
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    await file?.close().catch(() => {});
    if (temporary) await fs.rm(temporary, { force: true }).catch(() => {});
  }
}

module.exports = { writeDownload };
