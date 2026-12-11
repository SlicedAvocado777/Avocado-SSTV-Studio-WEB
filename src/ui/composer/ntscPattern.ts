/**
 * Offline procedural SMPTE / NTSC Color Bars Test Pattern generator.
 * Produces a high-resolution data URL via offscreen HTMLCanvasElement with
 * zero external image dependencies (100% offline PWA compatible).
 */
export function generateNtscTestPatternDataUrl(width = 960, height = 720): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const topH = Math.round(height * 0.67);
  const midH = Math.round(height * 0.08);
  const botY = topH + midH;
  const botH = height - botY;

  // 1. Top 67%: 7 standard 75% SMPTE/NTSC color bars
  const topBars = [
    '#C0C0C0', // 75% White / Gray
    '#C0C000', // 75% Yellow
    '#00C0C0', // 75% Cyan
    '#00C000', // 75% Green
    '#C000C0', // 75% Magenta
    '#C00000', // 75% Red
    '#0000C0', // 75% Blue
  ];
  for (let i = 0; i < 7; i++) {
    const x0 = Math.round((i * width) / 7);
    const x1 = Math.round(((i + 1) * width) / 7);
    ctx.fillStyle = topBars[i];
    ctx.fillRect(x0, 0, x1 - x0, topH);
  }

  // 2. Middle 8%: 7 reverse chroma castellated patches
  const midBars = [
    '#0000C0', // Blue
    '#131313', // Black
    '#C000C0', // Magenta
    '#131313', // Black
    '#00C0C0', // Cyan
    '#131313', // Black
    '#C0C0C0', // 75% White / Gray
  ];
  for (let i = 0; i < 7; i++) {
    const x0 = Math.round((i * width) / 7);
    const x1 = Math.round(((i + 1) * width) / 7);
    ctx.fillStyle = midBars[i];
    ctx.fillRect(x0, topH, x1 - x0, midH);
  }

  // 3. Bottom 25%: -I, 100% White, +Q, Black, PLUGE (-4% / 0% / +4%), and Grayscale Reference
  // Left 5/7 split into 4 equal SMPTE bottom blocks (-I, White, +Q, Black)
  const leftRegionW = Math.round((width * 5) / 7);
  const leftBlocks = [
    '#00214C', // -I
    '#F5F5F5', // 100% White reference
    '#32006A', // +Q
    '#131313', // 0% Black reference
  ];
  for (let i = 0; i < 4; i++) {
    const x0 = Math.round((i * leftRegionW) / 4);
    const x1 = Math.round(((i + 1) * leftRegionW) / 4);
    ctx.fillStyle = leftBlocks[i];
    ctx.fillRect(x0, botY, x1 - x0, botH);
  }

  // Next 1/7: PLUGE black level trio (-4% superblack, 0% black, +4% dark gray)
  const plugeX0 = leftRegionW;
  const plugeX1 = Math.round((width * 6) / 7);
  const plugeW = plugeX1 - plugeX0;
  const plugeColors = ['#070707', '#131313', '#222222'];
  for (let i = 0; i < 3; i++) {
    const x0 = plugeX0 + Math.round((i * plugeW) / 3);
    const x1 = plugeX0 + Math.round(((i + 1) * plugeW) / 3);
    ctx.fillStyle = plugeColors[i];
    ctx.fillRect(x0, botY, x1 - x0, botH);
  }

  // Final 1/7: 5-step vertical grayscale calibration bar
  const grayX0 = plugeX1;
  const grayW = width - grayX0;
  const graySteps = ['#EAEAEA', '#B4B4B4', '#808080', '#4A4A4A', '#1A1A1A'];
  for (let i = 0; i < graySteps.length; i++) {
    const y0 = botY + Math.round((i * botH) / graySteps.length);
    const y1 = botY + Math.round(((i + 1) * botH) / graySteps.length);
    ctx.fillStyle = graySteps[i];
    ctx.fillRect(grayX0, y0, grayW, y1 - y0);
  }

  return canvas.toDataURL('image/png');
}
