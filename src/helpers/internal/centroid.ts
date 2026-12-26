export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * Compute the centroid of a CDP quad.
 *
 * A quad is a flat array of 8 numbers: [x1, y1, x2, y2, x3, y3, x4, y4].
 * The centroid is the average of the four corner points.
 */
export const centroid = (quad: ReadonlyArray<number>): Point => {
  if (quad.length < 8) {
    return { x: 0, y: 0 };
  }
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0] = quad;
  const x = (x1 + x2 + x3 + x4) / 4;
  const y = (y1 + y2 + y3 + y4) / 4;
  return { x, y };
};
