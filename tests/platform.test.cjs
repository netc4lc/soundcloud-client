const assert = require('node:assert/strict');
const { test } = require('node:test');
const { usesWayland, mainWindowBounds, centeredWorkAreaBounds } = require('../electron/window-platform.cjs');

test('uses native Wayland dragging only on a Wayland backend', () => {
  const wayland = { WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' };
  assert.equal(usesWayland('linux', wayland, []), true);
  assert.equal(usesWayland('linux', wayland, ['--ozone-platform=x11']), false);
  assert.equal(usesWayland('linux', wayland, ['--ozone-platform=headless']), false);
  assert.equal(usesWayland('linux', {}, ['--ozone-platform=wayland']), true);
  assert.equal(usesWayland('darwin', wayland, []), false);
  assert.equal(usesWayland('win32', wayland, []), false);
});

test('fits the initial and minimum window to the native work area', () => {
  assert.deepEqual(mainWindowBounds({ width: 800, height: 540 }), {
    width: 800, height: 540, minWidth: 800, minHeight: 540,
  });
  assert.deepEqual(mainWindowBounds({ width: 1920, height: 1040 }), {
    width: 1300, height: 870, minWidth: 1024, minHeight: 700,
  });
  assert.deepEqual(centeredWorkAreaBounds({ x: 0, y: 25, width: 1440, height: 875 }), {
    width: 1300, height: 870, minWidth: 1024, minHeight: 700, x: 70, y: 28,
  });
});
