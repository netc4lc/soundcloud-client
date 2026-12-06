const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createReadStream, statSync } = require('node:fs');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const { load } = createRequire(require.resolve('electron-updater/package.json'))('js-yaml');
const { version } = require('../package.json');

const expected = {
  win32: {
    files: [
      `SoundCloud-Desktop-Setup-${version}.exe`,
      `SoundCloud-Desktop-Portable-${version}-x64.exe`,
      `SoundCloud-Desktop-Portable-${version}-arm64.exe`,
    ],
    updates: [['latest.yml', `SoundCloud-Desktop-Setup-${version}.exe`]],
  },
  darwin: {
    files: [`SoundCloud-Desktop-${version}-universal.dmg`, `SoundCloud-Desktop-${version}-universal.zip`],
    updates: [['latest-mac.yml', `SoundCloud-Desktop-${version}-universal.zip`]],
  },
  linux: {
    files: [
      `SoundCloud-Desktop-${version}-x86_64.AppImage`, `SoundCloud-Desktop-${version}-amd64.deb`,
      `SoundCloud-Desktop-${version}-arm64.AppImage`, `SoundCloud-Desktop-${version}-arm64.deb`,
    ],
    updates: [
      ['latest-linux.yml', `SoundCloud-Desktop-${version}-x86_64.AppImage`],
      ['latest-linux-arm64.yml', `SoundCloud-Desktop-${version}-arm64.AppImage`],
    ],
  },
};

async function verify(platform, directory) {
  const target = expected[platform];
  assert(target, `Unsupported release platform: ${platform}`);
  const files = await readdir(directory);
  if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, `v${version}`);
  for (const file of target.files) {
    assert(files.includes(file), `Missing ${file} in ${directory}`);
    assert(statSync(path.join(directory, file)).size > 0, `Empty release file ${file}`);
  }
  for (const [manifestName, updateFile] of target.updates) {
    const info = load(await readFile(path.join(directory, manifestName), 'utf8'));
    assert.equal(info.version, version);
    assert(info.files.some(({ url }) => url === updateFile), `${manifestName} must include ${updateFile}`);
    for (const { url, size, sha512 } of info.files) {
      assert.equal(url, path.basename(url));
      const target = path.join(directory, url);
      assert.equal(statSync(target).size, size, url);
      const hash = createHash('sha512');
      for await (const chunk of createReadStream(target)) hash.update(chunk);
      assert.equal(hash.digest('base64'), sha512, url);
    }
  }
  console.log(`Verified ${target.files.length} ${platform} packages and their update assets`);
}

verify(process.argv[2] || process.platform, process.argv[3] || 'release').catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
