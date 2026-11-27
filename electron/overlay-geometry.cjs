const layout = require('./overlay-layout.json');

function getWindowSize(card, padding) {
  return { width: card.width + 2 * padding.x, height: card.height + padding.top + padding.bottom };
}

function getCardBounds(content, card, padding) {
  const width = Math.min(card.width, content.width - 2 * padding.x);
  const height = Math.min(card.height, content.height - padding.top - padding.bottom);
  return { x: content.x + (content.width - width) / 2, y: content.y + padding.top, width, height };
}

function isInsideCard(point, bounds, radius) {
  const { width, height } = bounds;
  const x = point.x - bounds.x;
  const y = point.y - bounds.y;
  if (x < 0 || y < 0 || x >= width || y >= height) return false;
  const corner = Math.min(radius, width / 2, height / 2);
  const dx = x - Math.min(width - corner, Math.max(corner, x));
  const dy = y - Math.min(height - corner, Math.max(corner, y));
  return dx * dx + dy * dy <= corner * corner;
}

function fitInWorkArea(bounds, area) {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.round(Math.max(area.x, Math.min(bounds.x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(bounds.y, area.y + area.height - height))),
    width,
    height,
  };
}

function readCardSize(payload) {
  if (![payload?.width, payload?.height, payload?.radius].every(Number.isFinite)) return null;
  return {
    width: Math.max(layout.minWidth, Math.min(layout.maxWidth, Math.round(payload.width))),
    height: Math.max(layout.compactHeight, Math.min(layout.expandedHeight + layout.settingsHeight, Math.round(payload.height))),
    radius: Math.max(0, Math.min(25, Math.round(payload.radius))),
  };
}

module.exports = { getWindowSize, getCardBounds, isInsideCard, fitInWorkArea, readCardSize };
