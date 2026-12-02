/** Bounding box of a texture's non-transparent ("filled") pixels, used to
 *  report the texture's real dimensions while ignoring empty/transparent squares. */
export interface ContentBounds {
  width: number;
  height: number;
  contentWidth: number;
  contentHeight: number;
  empty: boolean;
}

export function computeContentBounds(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): ContentBounds {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const empty = maxX < 0;
  return {
    width,
    height,
    contentWidth: empty ? 0 : maxX - minX + 1,
    contentHeight: empty ? 0 : maxY - minY + 1,
    empty,
  };
}
