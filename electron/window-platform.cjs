function usesWayland(platform = process.platform, env = process.env, argv = process.argv) {
  if (platform !== 'linux') return false;
  const option = argv.find((arg) => arg.startsWith('--ozone-platform='));
  const backend = option?.slice('--ozone-platform='.length);
  if (backend && backend !== 'auto') return backend === 'wayland';
  return Boolean(env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland');
}

function mainWindowBounds(workArea) {
  const width = Math.min(1300, workArea.width);
  const height = Math.min(870, workArea.height);
  return {
    width,
    height,
    minWidth: Math.min(1024, width),
    minHeight: Math.min(700, height),
  };
}

function centeredWorkAreaBounds(workArea) {
  const size = mainWindowBounds(workArea);
  const x = Math.round((workArea.x || 0) + Math.max(0, (workArea.width - size.width) / 2));
  const y = Math.round((workArea.y || 0) + Math.max(0, (workArea.height - size.height) / 2));
  return { ...size, x, y };
}

module.exports = { usesWayland, mainWindowBounds, centeredWorkAreaBounds };
