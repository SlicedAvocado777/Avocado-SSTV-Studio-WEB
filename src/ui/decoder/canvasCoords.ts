/**
 * Maps a pointer/touch client coordinate `(clientX, clientY)` onto the actual rendered
 * image pixel coordinates `(x, y)` inside an element styled with `object-fit: contain`
 * (or matching content aspect ratio), accurately subtracting letterbox / pillarbox margins.
 */
export function mapClientPointToImageCoords(
  clientX: number,
  clientY: number,
  rect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  imageWidth: number,
  imageHeight: number,
): { readonly x: number; readonly y: number; readonly inside: boolean } {
  if (rect.width <= 0 || rect.height <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return { x: 0, y: 0, inside: false };
  }

  const elemAspect = rect.width / rect.height;
  const imgAspect = imageWidth / imageHeight;

  let drawWidth: number;
  let drawHeight: number;
  let offsetX: number;
  let offsetY: number;

  if (elemAspect > imgAspect) {
    // Pillarboxed: empty vertical bars on left and right
    drawHeight = rect.height;
    drawWidth = rect.height * imgAspect;
    offsetX = (rect.width - drawWidth) * 0.5;
    offsetY = 0;
  } else {
    // Letterboxed: empty horizontal bars on top and bottom
    drawWidth = rect.width;
    drawHeight = rect.width / imgAspect;
    offsetX = 0;
    offsetY = (rect.height - drawHeight) * 0.5;
  }

  const localX = clientX - rect.left - offsetX;
  const localY = clientY - rect.top - offsetY;
  const inside =
    localX >= 0 && localX <= drawWidth && localY >= 0 && localY <= drawHeight;

  const x = Math.max(0, Math.min(imageWidth, (localX / drawWidth) * imageWidth));
  const y = Math.max(0, Math.min(imageHeight, (localY / drawHeight) * imageHeight));
  return { x, y, inside };
}
