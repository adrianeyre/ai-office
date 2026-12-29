import type { Vec3 } from "./camera-rig.ts";

// The maths the character kit is sculpted with, without three.js: smooth
// curves through a few numbers, bodies built from cross-sections (a
// torso, a limb, a head), tubes swept along a path (a finger, a lock of
// hair, a strap) and panels cut to fit a body (a lapel, a pocket). Each
// gives a `SurfacePoint`, which avatar-geometry.ts samples as finely as
// the quality setting asks.

/**
 * A point of a surface: `u` goes across or around it and `v` along it, each
 * 0 to 1; `across` and `along` are how many steps it is sampled in, for a
 * surface that keeps its outermost step for an edge.
 */
export type SurfacePoint = (
  u: number,
  v: number,
  across: number,
  along: number,
) => Vec3;

export const clamp = (value: number, low = 0, high = 1): number =>
  Math.min(Math.max(value, low), high);

export const mix = (from: number, to: number, share: number): number =>
  from + (to - from) * share;

/** 0 below `from`, 1 above `to`, and a smooth step between. */
export function smoothstep(from: number, to: number, value: number): number {
  const share = clamp((value - from) / (to - from));
  return share * share * (3 - 2 * share);
}

/** A bell: 1 at the middle, falling off over `width` either side. */
export const bell = (distance: number, width: number): number =>
  Math.exp(-((distance / width) ** 2));

/**
 * A smooth curve through `values` at `knots` (rising), which never
 * overshoots them (a monotone cubic), so a body has no accidental bulges.
 * Before the first knot and after the last it holds still.
 */
export function curveThrough(
  knots: readonly number[],
  values: readonly number[],
): (at: number) => number {
  const count = knots.length;
  const knot = (index: number) => knots[clamp(index, 0, count - 1)] ?? 0;
  const value = (index: number) => values[clamp(index, 0, count - 1)] ?? 0;
  const slopes = Array.from({ length: Math.max(count - 1, 0) }, (_, index) => {
    const gap = knot(index + 1) - knot(index);
    return gap <= 0 ? 0 : (value(index + 1) - value(index)) / gap;
  });
  const tangents = Array.from({ length: count }, (_, index) => {
    const before = slopes[index - 1];
    const after = slopes[index];
    if (before === undefined || after === undefined) {
      return before ?? after ?? 0;
    }
    // A turning point is level; otherwise the slopes' harmonic mean.
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return (at) => {
    if (at <= knot(0)) {
      return value(0);
    }
    if (at >= knot(count - 1)) {
      return value(count - 1);
    }
    let index = 0;
    while (index < count - 2 && at > knot(index + 1)) {
      index += 1;
    }
    const gap = knot(index + 1) - knot(index);
    const t = (at - knot(index)) / gap;
    const [start = 0, end = 0] = [tangents[index], tangents[index + 1]];
    return (
      (1 + 2 * t) * (1 - t) ** 2 * value(index) +
      t * (1 - t) ** 2 * gap * start +
      t * t * (3 - 2 * t) * value(index + 1) +
      t * t * (t - 1) * gap * end
    );
  };
}

/** One cross-section of a body, at a height. */
export interface Section {
  readonly y: number;
  /** Half its width. */
  readonly width: number;
  /** How far it reaches in front of its centre, and behind it. */
  readonly front: number;
  readonly back: number;
  /** Its centre. */
  readonly x?: number;
  readonly z?: number;
  /** How square it is: 2 is an ellipse, more is boxier. */
  readonly square?: number;
}

/** A body built from cross-sections, from its lowest to its highest. */
export interface Stack {
  readonly bottom: number;
  readonly top: number;
  /** The cross-section at a height. */
  readonly section: (y: number) => Required<Section>;
  /**
   * The surface at `angle` about the vertical (0 in front, +90° at +x) and
   * height `y`, `lift` metres off it.
   */
  readonly point: (angle: number, y: number, lift?: number) => Vec3;
  /** The front (or the back) of the surface at `x` across it. */
  readonly facing: (
    x: number,
    y: number,
    lift?: number,
    back?: boolean,
  ) => Vec3;
}

const power = (value: number, exponent: number) =>
  Math.sign(value) * Math.abs(value) ** exponent;

/**
 * A body from its cross-sections, listed in any order. `shape` may push the
 * surface about: it is given a point and its angle and height, and gives
 * the point back moved (a nose, a fold of cloth).
 */
export function stackOf(
  sections: readonly Section[],
  shape: (point: Vec3, angle: number, y: number) => Vec3 = (point) => point,
): Stack {
  const sorted = [...sections].sort((one, other) => one.y - other.y);
  const heights = sorted.map(({ y }) => y);
  const through = (of: (section: Section) => number) =>
    curveThrough(heights, sorted.map(of));
  const width = through((section) => section.width);
  const front = through((section) => section.front);
  const back = through((section) => section.back);
  const x = through((section) => section.x ?? 0);
  const z = through((section) => section.z ?? 0);
  const square = through((section) => section.square ?? 2);
  const section = (y: number): Required<Section> => ({
    y,
    width: width(y),
    front: front(y),
    back: back(y),
    x: x(y),
    z: z(y),
    square: square(y),
  });
  const point = (angle: number, y: number, lift = 0): Vec3 => {
    const at = section(y);
    const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
    const exponent = 2 / at.square;
    return shape(
      [
        at.x + (at.width + lift) * power(sin, exponent),
        y,
        at.z + ((cos >= 0 ? at.front : at.back) + lift) * power(cos, exponent),
      ],
      angle,
      y,
    );
  };
  return {
    bottom: heights[0] ?? 0,
    top: heights.at(-1) ?? 0,
    section,
    point,
    facing(across, y, lift = 0, behind = false) {
      const at = section(y);
      const share = clamp((across - at.x) / Math.max(at.width, 1e-6), -1, 1);
      const angle = Math.asin(power(share, at.square / 2));
      return point(behind ? Math.PI - angle : angle, y, lift);
    },
  };
}

/** A turn round a body, `u` from 0 at its back, by +x's far side, to 1. */
export const angleAt = (u: number): number => (u * 2 - 1) * Math.PI;

/** How a body's surface is taken from its stack. */
export interface WrapOptions {
  readonly from?: number;
  readonly to?: number;
  readonly lift?: number;
  /** Closes the top or the bottom in a dome, over this height. */
  readonly roundTop?: number;
  readonly roundBottom?: number;
  /** Turns the bottom edge under, this thick: a sleeve's or a shirt's hem. */
  readonly hem?: number;
}

/** A body's skin from its `to` height (`v` 0) down to its `from` (`v` 1). */
export function wrap(stack: Stack, options: WrapOptions = {}): SurfacePoint {
  const {
    from = stack.bottom,
    to = stack.top,
    lift = 0,
    roundTop = 0,
    roundBottom = 0,
    hem = 0,
  } = options;
  return (u, v, _across, along) => {
    const angle = angleAt(u);
    // The last two rows of a hem turn under and in, if there are rows to
    // spare: a short sleeve seen from afar has only two.
    const hemRows = hem > 0 && along >= 4 ? 2 : 0;
    const row = v * along;
    const body = along - hemRows;
    const down = clamp(row / body);
    // Rows gather where the surface closes, so a dome stays round.
    const eased =
      down -
      (((roundTop > 0 ? 1 : 0) * Math.sin(2 * Math.PI * down) * (1 - down) +
        (roundBottom > 0 ? 1 : 0) * Math.sin(2 * Math.PI * down) * down) /
        (2 * Math.PI)) *
        0.9;
    const y = mix(to, from, eased);
    if (row > body + 1e-6) {
      const inwards = row - body;
      return stack.point(
        angle,
        from + hem * (inwards > 1.5 ? 0.9 : 0),
        lift - hem * (inwards > 1.5 ? 1.6 : 0.8),
      );
    }
    let shrink = 1;
    if (roundTop > 0 && y > to - roundTop) {
      shrink = Math.sqrt(Math.max(1 - (1 - (to - y) / roundTop) ** 2, 0));
    }
    if (roundBottom > 0 && y < from + roundBottom) {
      shrink *= Math.sqrt(Math.max(1 - (1 - (y - from) / roundBottom) ** 2, 0));
    }
    const [x, height, z] = stack.point(angle, y, lift);
    if (shrink === 1) {
      return [x, height, z];
    }
    const centre = stack.section(y);
    return [mix(centre.x, x, shrink), height, mix(centre.z, z, shrink)];
  };
}

const subtract = (one: Vec3, other: Vec3): Vec3 => [
  one[0] - other[0],
  one[1] - other[1],
  one[2] - other[2],
];
const cross = (one: Vec3, other: Vec3): Vec3 => [
  one[1] * other[2] - one[2] * other[1],
  one[2] * other[0] - one[0] * other[2],
  one[0] * other[1] - one[1] * other[0],
];
const lengthOf = (vector: Vec3) => Math.hypot(...vector);
const normalised = (vector: Vec3): Vec3 => {
  const length = lengthOf(vector) || 1;
  return [vector[0] / length, vector[1] / length, vector[2] / length];
};

/** A smooth path through points, `t` 0 to 1 along its length. */
export function pathThrough(points: readonly Vec3[]): {
  readonly at: (t: number) => Vec3;
  readonly length: number;
  /** Each point's place along it. */
  readonly knots: readonly number[];
} {
  const gaps = points
    .slice(1)
    .map((point, index) => lengthOf(subtract(point, points[index] ?? point)));
  const length = gaps.reduce((sum, gap) => sum + gap, 0) || 1;
  let reached = 0;
  const knots = [0, ...gaps.map((gap) => (reached += gap) / length)];
  // Straight ends and rounded middles: Catmull-Rom on the chords' lengths.
  const tangent = (index: number, axis: 0 | 1 | 2): number => {
    const before = Math.max(index - 1, 0);
    const after = Math.min(index + 1, points.length - 1);
    const span = (knots[after] ?? 1) - (knots[before] ?? 0) || 1;
    return (
      ((points[after]?.[axis] ?? 0) - (points[before]?.[axis] ?? 0)) / span
    );
  };
  const along = (t: number, axis: 0 | 1 | 2): number => {
    let index = 0;
    while (index < points.length - 2 && t > (knots[index + 1] ?? 1)) {
      index += 1;
    }
    const [start = 0, end = 1] = [knots[index], knots[index + 1]];
    const gap = end - start || 1;
    const share = clamp((t - start) / gap);
    const [a = 0, b = 0] = [points[index]?.[axis], points[index + 1]?.[axis]];
    return (
      (1 + 2 * share) * (1 - share) ** 2 * a +
      share * (1 - share) ** 2 * gap * tangent(index, axis) +
      share * share * (3 - 2 * share) * b +
      share * share * (share - 1) * gap * tangent(index + 1, axis)
    );
  };
  return {
    at: (t) => [along(t, 0), along(t, 1), along(t, 2)],
    length,
    knots,
  };
}

/** How a tube is swept along its path. */
export interface SweepOptions {
  /** The way its thin side faces; across it, it is `widths` wide. */
  readonly facing?: Vec3;
  /** Its thickness against its width (1: round). */
  readonly flat?: number;
  /** Closed in a dome at each end (the default), or cut square. */
  readonly round?: boolean;
  /** The path joins up with itself: a ring, a collar. */
  readonly loop?: boolean;
}

/** A tube along a path, half `widths` wide at each of its points. */
export function sweep(
  points: readonly Vec3[],
  widths: readonly number[],
  {
    facing = [0, 0, 1],
    flat = 1,
    round = true,
    loop = false,
  }: SweepOptions = {},
): SurfacePoint {
  const path = pathThrough(points);
  const width = curveThrough(
    path.knots,
    path.knots.map(
      (_, index) => widths[Math.min(index, widths.length - 1)] ?? 0,
    ),
  );
  return (u, v) => {
    const eased =
      round && !loop
        ? v - (Math.sin(2 * Math.PI * v) / (2 * Math.PI)) * 0.8
        : v;
    const centre = path.at(eased);
    const step = 0.002;
    const wrapAt = (t: number) => (loop ? (t + 1) % 1 : clamp(t));
    const direction = normalised(
      subtract(path.at(wrapAt(eased + step)), path.at(wrapAt(eased - step))),
    );
    const side = normalised(cross(direction, facing));
    const out = cross(side, direction);
    let half = width(eased);
    if (round && !loop) {
      const end = Math.min(eased, 1 - eased) * path.length;
      if (end < half) {
        half *= Math.sqrt(Math.max(1 - (1 - end / half) ** 2, 0));
      }
    }
    const angle = angleAt(u);
    const [across, thick] = [
      half * Math.sin(angle),
      half * flat * Math.cos(angle),
    ];
    return [
      centre[0] + side[0] * across + out[0] * thick,
      centre[1] + side[1] * across + out[1] * thick,
      centre[2] + side[2] * across + out[2] * thick,
    ];
  };
}

/** A panel's edges across a body at a height. */
export interface PanelRow {
  readonly y: number;
  readonly left: number;
  readonly right: number;
}

/**
 * A flat panel cut to a body's front (or back), `lift` metres thick, its
 * edges turned down onto it: a lapel, a pocket, a placket, a bib. Its rows
 * go from the top down.
 */
export function panel(
  stack: Stack,
  rows: readonly PanelRow[],
  lift: number,
  back = false,
): SurfacePoint {
  const path = rows.map((_, index) => index / Math.max(rows.length - 1, 1));
  const y = curveThrough(
    path,
    rows.map((row) => row.y),
  );
  const left = curveThrough(
    path,
    rows.map((row) => row.left),
  );
  const right = curveThrough(
    path,
    rows.map((row) => row.right),
  );
  return (u, v, across, along) => {
    const [column, row] = [Math.round(u * across), Math.round(v * along)];
    const edge =
      column === 0 || column === across || row === 0 || row === along;
    // The outermost step is the panel's own thickness, straight down.
    const s = clamp((column - 1) / Math.max(across - 2, 1));
    const t = clamp((row - 1) / Math.max(along - 2, 1));
    return stack.facing(
      mix(left(t), right(t), s),
      y(t),
      edge ? -0.003 : lift,
      back,
    );
  };
}

/** How a garment is cut from a body's stack. */
export interface ShellOptions {
  /** Its top edge, at each angle: a neckline. */
  readonly top: (angle: number) => number;
  /** Its bottom edge, at each angle. */
  readonly bottom: (angle: number) => number;
  readonly lift?: number;
  /** Half how far it stands open down the front, at each height. */
  readonly gap?: (y: number) => number;
  /** How thick its cloth is, seen at its edges. */
  readonly thick?: number;
}

/**
 * A garment round a body, cut to its own edges: closed all round, or open
 * down the front like a jacket. Its outermost steps turn under, so it
 * shows its thickness.
 */
export function shell(
  stack: Stack,
  { top, bottom, lift = 0, gap, thick = 0.004 }: ShellOptions,
): SurfacePoint {
  return (u, v, across, along) => {
    const row = Math.round(v * along);
    const column = Math.round(u * across);
    const down = clamp(row / Math.max(along - 1, 1));
    const height = (angle: number) => mix(top(angle), bottom(angle), down);
    let angle = angleAt(u);
    if (gap !== undefined) {
      const share = clamp((column - 1) / Math.max(across - 2, 1));
      const about = height(0);
      const { width, square } = stack.section(about);
      const open = Math.asin(
        clamp(gap(about) / Math.max(width + lift, 1e-6)) ** (square / 2),
      );
      angle = mix(open, 2 * Math.PI - open, share);
    }
    const y = height(angle > Math.PI ? angle - 2 * Math.PI : angle);
    const under =
      row === along ||
      (gap !== undefined && (column === 0 || column === across));
    return stack.point(angle, y, under ? lift - thick : lift);
  };
}

/** How near a point is to the nearest of a scatter of points, 0 (at one) to 1. */
export function cells(x: number, y: number, z: number): number {
  let nearest = 1;
  const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const scatter = (a: number, b: number, c: number, seed: number) => {
    const wave = Math.sin(a * 127.1 + b * 311.7 + c * 74.7 + seed) * 43_758.545;
    return wave - Math.floor(wave);
  };
  for (let a = i - 1; a <= i + 1; a += 1) {
    for (let b = j - 1; b <= j + 1; b += 1) {
      for (let c = k - 1; c <= k + 1; c += 1) {
        nearest = Math.min(
          nearest,
          Math.hypot(
            a + scatter(a, b, c, 1) - x,
            b + scatter(a, b, c, 2) - y,
            c + scatter(a, b, c, 3) - z,
          ),
        );
      }
    }
  }
  return nearest;
}

/** Repeatable, smooth noise in -1 to 1, for folds and strands. */
export function noise(x: number, y = 0, z = 0): number {
  const lattice = (i: number, j: number, k: number) => {
    const wave = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43_758.545_3;
    return (wave - Math.floor(wave)) * 2 - 1;
  };
  const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  const [a, b, c] = [ease(x - i), ease(y - j), ease(z - k)];
  const plane = (depth: number) =>
    mix(
      mix(lattice(i, j, depth), lattice(i + 1, j, depth), a),
      mix(lattice(i, j + 1, depth), lattice(i + 1, j + 1, depth), a),
      b,
    );
  return mix(plane(k), plane(k + 1), c);
}
