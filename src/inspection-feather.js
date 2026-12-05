// The transition occupies 12% of this pane, capped at 96 CSS pixels.
export function featherRadius(width, pixelRatio = 1) {
  return Math.min(width * 0.06, 48 * pixelRatio);
}

export function featherGradient(ctx, start, end, reverse) {
  const gradient = ctx.createLinearGradient(start, 0, end, 0);
  for (let i = 0; i <= 8; i++) {
    const x = i / 8, t = x * x * (3 - 2 * x);
    gradient.addColorStop(x, 'rgba(0,0,0,' + (reverse ? 1 - t : t) + ')');
  }
  return gradient;
}
