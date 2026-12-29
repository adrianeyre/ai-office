import type { Avatar } from "@ai-office/shared/avatar";

import { bodyOf, clothWeights, type Body } from "./avatar-body.ts";
import { hairRadii, hairShapes } from "./avatar-hair.ts";
import type { Head } from "./avatar-head.ts";
import { tailor } from "./avatar-outfits.ts";
import { hatFrame } from "./avatar-parts.ts";
import type { BoneName, Rig } from "./avatar-rig.ts";
import {
  add,
  bothSides,
  surface,
  type AvatarFinish,
  type AvatarShape,
  type BoneWeights,
  type Tint,
} from "./avatar-shapes.ts";
import {
  angleAt,
  bell,
  clamp,
  curveThrough,
  mix,
  noise,
  shell,
  smoothstep,
  stackOf,
  sweep,
  type Stack,
  type SurfacePoint,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";

// What the seasonal costumes (seasonal-dress.ts) are made of, cut from the
// wearer's own head and body like the wardrobe is: hats, capes, robes, fur
// trims, ribbons wound round a limb, bones, and things held in the hand.

/** Everything a costume needs to know about who wears it. */
export interface Fitting {
  readonly avatar: Avatar;
  readonly rig: Rig;
  readonly s: number;
  readonly head: Head;
  readonly body: Body;
  readonly cut: ReturnType<typeof tailor>;
  readonly weights: (point: Vec3) => BoneWeights;
}

export function fitting(avatar: Avatar, rig: Rig): Fitting {
  const body = bodyOf(avatar, rig);
  return {
    avatar,
    rig,
    s: rig.scale,
    head: hatFrame(avatar, rig).head,
    body,
    cut: tailor(body),
    weights: clothWeights(rig),
  };
}

/** A shape, small fabric unless it says otherwise. */
export const part = (
  shape: AvatarShape extends infer Each
    ? Each extends AvatarShape
      ? Omit<Each, "finish" | "detail"> &
          Partial<Pick<Each, "finish" | "detail">>
      : never
    : never,
): AvatarShape => ({ finish: "fabric", detail: "small", ...shape });

/** The shapes whose names match, changed; the rest as they are. */
export const change = (
  shapes: readonly AvatarShape[],
  names: RegExp,
  to: { readonly tint?: Tint; readonly finish?: AvatarFinish },
): AvatarShape[] =>
  shapes.map((shape) => (names.test(shape.name) ? { ...shape, ...to } : shape));

export const without = (
  shapes: readonly AvatarShape[],
  names: RegExp,
): AvatarShape[] => shapes.filter(({ name }) => !names.test(name));

/** The eyes, lids, brows and lips, for a face that has others. */
export const features =
  /(eye|iris|pupil|catchlight|lid|lashes|brow|lip|mouth|nostril)/;

/** The Avatar's hair pressed down under a hat, and any cap taken off. */
export function underHat(
  shapes: readonly AvatarShape[],
  avatar: Avatar,
  rig: Rig,
): AvatarShape[] {
  const { head } = hatFrame(avatar, rig);
  const own = new Set(hairShapes(avatar, rig, head).map(({ name }) => name));
  return [
    ...shapes.filter(({ name }) => !own.has(name) && !name.startsWith("cap")),
    ...hairShapes(avatar, rig, head, true),
  ];
}

/** Fur: a thick roll of tufts along a line, joined up when it is a `loop`. */
export const fur = (
  name: string,
  bone: BoneName,
  tint: Tint,
  points: readonly Vec3[],
  thick: number,
  options: {
    readonly loop?: boolean;
    readonly weights?: (point: Vec3) => BoneWeights;
    readonly along?: number;
  } = {},
): AvatarShape => {
  const loop = options.loop ?? true; // Level round a hem; facing forwards down a front.
  const facing: Vec3 = loop ? [0, 1, 0] : [0, 0, 1];
  const roll = sweep(points, [thick], { loop, facing });
  const smooth = sweep(points, [thick * 0.02], { loop, facing });
  const tuft = (u: number, v: number) =>
    noise(
      Math.sin(u * Math.PI * 2) * 1.6 + 5,
      Math.cos(u * Math.PI * 2) * 1.6,
      v * 26,
    );
  return surface({
    name,
    bone,
    tint,
    finish: "curls",
    across: 8,
    along: options.along ?? 38,
    ...(options.weights === undefined ? {} : { weights: options.weights }),
    point: (u, v, across, along) => {
      const out = roll(u, v, across, along);
      const middle = smooth(u, v, across, along);
      const puff = 1 + 0.2 * tuft(u % 1, v % 1);
      return [
        mix(middle[0], out[0], puff),
        mix(middle[1], out[1], puff),
        mix(middle[2], out[2], puff),
      ];
    },
    shade: (_point, u, v) => 0.94 + 0.12 * tuft(u % 1, v % 1),
  });
};

/** A ball: a pompom of fluff, or a smooth bead. */
export const ball = (
  name: string,
  bone: BoneName,
  tint: Tint,
  at: Vec3,
  radius: number,
  finish: AvatarFinish = "curls",
  weights?: (point: Vec3) => BoneWeights,
): AvatarShape =>
  surface({
    name,
    bone,
    tint,
    finish,
    across: 14,
    along: 9,
    ...(weights === undefined ? {} : { weights }),
    point: (u, v) => {
      const [turn, down] = [angleAt(u), v * Math.PI];
      const way: Vec3 = [
        Math.sin(down) * Math.sin(turn),
        Math.cos(down),
        Math.sin(down) * Math.cos(turn),
      ];
      const puff =
        finish === "curls"
          ? 1 + 0.14 * noise(way[0] * 3 + 7, way[1] * 3, way[2] * 3)
          : 1;
      return [
        at[0] + way[0] * radius * puff,
        at[1] + way[1] * radius * puff,
        at[2] + way[2] * radius * puff,
      ];
    },
  });

/** Something stuck on the face at a place on it, in metres on an average head. */
export const onFace = (
  { head, s }: Fitting,
  name: string,
  tint: Tint,
  [x, y, lift]: Vec3,
  [wide, high, deep]: Vec3,
  finish: AvatarFinish = "plastic",
  roll = 0,
): AvatarShape =>
  part({
    name,
    kind: "ellipsoid",
    bone: "head",
    tint,
    finish,
    detail: "small",
    at: head.on(x, y, lift),
    rotation: [0, x * 9, roll],
    radii: [wide * s, high * s, deep * s],
  });

/** A line drawn on the face: a grin, a scar, a whisker's root. */
export const line = (
  { head, s }: Fitting,
  name: string,
  tint: Tint,
  points: readonly (readonly [number, number])[],
  widths: readonly number[],
  lift = 0.0015,
  finish: AvatarFinish = "skin",
): AvatarShape =>
  surface({
    name,
    bone: "head",
    tint,
    finish,
    across: 6,
    along: 16,
    point: sweep(
      points.map(([x, y]) => head.on(x, y, lift)),
      widths.map((width) => width * s),
      { flat: 0.5 },
    ),
  });

/**
 * A patch lying on a body: a round one with an uneven edge, such as a
 * stain, at `x` across and `y` up it.
 */
export const blot = (
  name: string,
  bone: BoneName,
  tint: Tint,
  on: Stack,
  [x, y]: readonly [number, number],
  [wide, high]: readonly [number, number],
  lift: number,
  options: {
    readonly rough?: number;
    readonly finish?: AvatarFinish;
    readonly weights?: (point: Vec3) => BoneWeights;
  } = {},
): AvatarShape =>
  surface({
    name,
    bone,
    tint,
    finish: options.finish ?? "fabric",
    across: 22,
    along: 5,
    awayFrom: [0, y, 0],
    ...(options.weights === undefined ? {} : { weights: options.weights }),
    point: (u, v) => {
      const angle = angleAt(u);
      const rough = options.rough ?? 0;
      const reach =
        v *
        (1 +
          rough *
            noise(
              Math.sin(angle) * 2.4 + x * 90,
              Math.cos(angle) * 2.4,
              y * 9,
            ));
      return on.facing(
        x + Math.sin(angle) * wide * reach,
        y + Math.cos(angle) * high * reach,
        v > 0.99 ? -0.001 : lift,
      );
    },
  });

/**
 * A ribbon laid along a body, `width` wide: `path` gives its angle round
 * the body and its height, from one end to the other.
 */
export const ribbon = (
  name: string,
  bone: BoneName,
  tint: Tint,
  on: Stack,
  path: (v: number) => readonly [angle: number, y: number],
  width: number,
  lift: number,
  options: {
    readonly finish?: AvatarFinish;
    readonly weights?: (point: Vec3) => BoneWeights;
    readonly along?: number;
  } = {},
): AvatarShape =>
  surface({
    name,
    bone,
    tint,
    finish: options.finish ?? "fabric",
    across: 3,
    along: options.along ?? 40,
    awayFrom: [
      on.section(path(0.5)[1]).x,
      path(0.5)[1],
      on.section(path(0.5)[1]).z,
    ],
    ...(options.weights === undefined ? {} : { weights: options.weights }),
    point: (u, v, across) => {
      const column = Math.round(u * across);
      const edge = column === 0 || column === across;
      const [angle, y] = path(v);
      return on.point(angle, y + (0.5 - u) * width, edge ? lift * 0.25 : lift);
    },
    shade: (_point, u) => (u < 0.01 || u > 0.99 ? 0.72 : 1),
  });

/** A stack round the head that hats and hoods are cut to, `grow` off it. */
export const hatStack = (
  { avatar, rig, head }: Fitting,
  grow: number,
): Stack => {
  const over = hairRadii(avatar, rig, head, true);
  const [cx, cy, cz] = head.centre;
  return stackOf(
    Array.from({ length: 13 }, (_, index) => {
      const t = Math.cos((index / 12) * (Math.PI / 2));
      const round = Math.sqrt(Math.max(1 - t ** 2.4, 0));
      return {
        y: cy + t * (over[1] + grow),
        x: cx,
        z: cz,
        width: (over[0] + grow) * round,
        front: (over[2] + grow) * round,
        back: (over[2] + grow) * round,
      };
    }),
  );
};

export interface PointedHat {
  readonly name: string;
  readonly tint: Tint;
  /** How tall it stands, and which way its tip falls, in metres. */
  readonly tall: number;
  readonly fall?: Vec3;
  /** How creased its cloth is. */
  readonly soft?: number;
  readonly finish?: AvatarFinish;
  /** How far up the head it sits: 0 its middle, 1 the crown. */
  readonly sits?: number;
  /** Its width at the bottom, against the head there. */
  readonly wide?: number;
}

/** A pointed hat fitted to the head, its tip bent over as it falls. */
export function pointedHat(
  fit: Fitting,
  {
    name,
    tint,
    tall,
    fall = [0, 0, 0],
    soft = 0,
    finish = "fabric",
    sits = 0.4,
    wide = 1,
  }: PointedHat,
): {
  readonly shape: AvatarShape;
  readonly tip: Vec3;
  readonly rim: (angle: number, out?: number, up?: number) => Vec3;
} {
  const { s, head } = fit;
  const over = hairRadii(fit.avatar, fit.rig, head, true);
  const [cx, cy, cz] = head.centre;
  const base = cy + over[1] * sits;
  const round = Math.sqrt(1 - sits ** 2.4) * wide;
  const [rx, rz] = [
    (over[0] + 0.005 * s) * round,
    (over[2] + 0.005 * s) * round,
  ];
  // It leans back a little, as a hat sits.
  const lean = (ahead: number) => ahead * 0.016 * s;
  const rim = (angle: number, out = 0, up = 0): Vec3 => [
    cx + Math.sin(angle) * (rx + out),
    base + up + lean(Math.cos(angle)),
    cz - 0.004 * s + Math.cos(angle) * (rz + out),
  ];
  const middle = (up: number): Vec3 => {
    const bend = up ** 2.2;
    return [
      cx + fall[0] * bend,
      base + up * tall * s + Math.min(fall[1], 0) * up ** 4,
      cz - 0.004 * s + fall[2] * bend,
    ];
  };
  const crown = Math.max(1 - sits, 0.2) * over[1];
  const point: SurfacePoint = (u, v) => {
    const angle = angleAt(u);
    const up = 1 - v;
    const [mx, my, mz] = middle(up);
    // Over the crown first, then in to the point.
    const covers = clamp((up * tall * s) / crown);
    const narrow = Math.max(
      1 - up,
      0.98 * Math.sqrt(Math.max(1 - covers ** 2.4, 0)) * (1 - up * 0.4),
    );
    const crease =
      1 +
      soft *
        noise(Math.sin(angle) * 1.4 + 3, up * 7, Math.cos(angle) * 1.4) *
        (0.3 + up);
    return [
      mx + Math.sin(angle) * rx * narrow * crease,
      my + lean(Math.cos(angle)) * (1 - up),
      mz + Math.cos(angle) * rz * narrow * crease,
    ];
  };
  return {
    rim,
    tip: middle(1),
    shape: surface({
      name,
      bone: "head",
      tint,
      finish,
      across: 28,
      along: 18,
      point,
      shade: (_at, u, v) =>
        1 +
        soft *
          1.5 *
          noise(
            Math.sin(angleAt(u)) * 1.4 + 3,
            (1 - v) * 7,
            Math.cos(angleAt(u)) * 1.4,
          ),
    }),
  };
}

/** Points round a hat's rim, or any ring, joined up. */
export const ringOf = (count: number, at: (angle: number) => Vec3): Vec3[] =>
  Array.from({ length: count + 1 }, (_, index) =>
    at((index / count) * Math.PI * 2),
  );

/** A wide, flat brim round a hat's rim, curved by `wave`. */
export const brim = (
  { s }: Fitting,
  name: string,
  tint: Tint,
  rim: (angle: number, out?: number, up?: number) => Vec3,
  wide: number,
  wave: (angle: number) => number,
  finish: AvatarFinish = "fabric",
): AvatarShape =>
  surface({
    name,
    bone: "head",
    tint,
    finish,
    across: 40,
    along: 8,
    // Out along the top, over the edge and back underneath.
    point: (u, v) => {
      const angle = angleAt(u);
      const out = Math.sin(Math.PI * v) ** 0.8 * wide * s;
      const top = v < 0.5 ? 1 : -1;
      return rim(
        angle,
        out - 0.004 * s,
        wave(angle) * (out / (wide * s)) ** 1.6 * s +
          top * 0.0028 * s * (1 - Math.sin(Math.PI * v) ** 8),
      );
    },
    shade: (_point, _u, v) => (v > 0.55 ? 0.72 : 1),
  });

/** A cape over the shoulders to the calves, lined, with a tall collar if asked. */
export function cape(
  fit: Fitting,
  outside: Tint,
  lining: Tint,
  options: { readonly collar?: boolean; readonly hem?: number } = {},
): AvatarShape[] {
  const { s, rig, cut } = fit;
  const chest = rig.build.shoulders;
  const depth = rig.build.depth;
  const hem = options.hem ?? 0.34;
  const at = (y: number, width: number, front: number, back: number) => ({
    y: y * s,
    width: width * s,
    front: front * s * depth,
    back: back * s * depth,
    z: -0.012 * s,
    square: 2,
  });
  const stack = stackOf(
    [
      at(hem, 0.34 * chest, 0.2, 0.33),
      at(0.8, 0.315 * chest, 0.17, 0.25),
      at(1.1, 0.29 * chest, 0.15, 0.185),
      at(1.27, 0.282 * chest, 0.13, 0.155),
      at(1.335, 0.246 * chest, 0.11, 0.135),
      at(1.375, 0.13 * chest, 0.082, 0.1),
      at(1.4, 0.078, 0.065, 0.078),
    ],
    ([x, y, z], angle) => {
      const down = smoothstep(1.3 * s, hem * s, y);
      const fold = Math.cos(angle * 13) * 0.045 * down;
      return [x * (1 + fold), y, z * (1 + fold)];
    },
  );
  const layer = (name: string, tint: Tint, lift: number, inside: boolean) =>
    surface({
      name,
      bone: "chest",
      tint,
      finish: "fabric",
      across: 56,
      along: 16,
      awayFrom: [0, 0.9 * s, 0],
      ...(inside ? { lining: true } : {}),
      point: shell(stack, {
        top: () => 1.398 * s,
        bottom: (angle) => (hem + 0.02 * Math.cos(angle * 13) * 0.3) * s,
        lift,
        gap: curveThrough(
          [hem * s, 1.1 * s, 1.36 * s, 1.4 * s],
          [0.25 * chest * s, 0.215 * chest * s, 0.07 * s, 0.03 * s],
        ),
        thick: 0,
      }),
      shade: ([, y], u) =>
        mix(
          1,
          0.8 + 0.2 * Math.cos(angleAt(u) * 12),
          smoothstep(1.3 * s, hem * s, y),
        ) * (inside ? 0.85 : 1),
    });
  const collar = (name: string, tint: Tint, out: number, inside: boolean) =>
    surface({
      name,
      bone: "chest",
      tint,
      finish: "fabric",
      across: 26,
      along: 6,
      awayFrom: [0, 1.4 * s, 0],
      ...(inside ? { lining: true } : {}),
      point: (u, v) => {
        const angle = mix(0.62, 2 * Math.PI - 0.62, u);
        const up = 1 - v;
        // Tallest at its points, either side of the face.
        const tall =
          0.095 + 0.05 * bell(Math.min(angle, 2 * Math.PI - angle) - 1.15, 0.5);
        return cut.collarAt(angle, out + 0.012 + up ** 1.4 * 0.055, up * tall);
      },
    });
  return [
    layer("cape", outside, 0.003 * s, false),
    layer("cape lining", lining, 0, true),
    ...(options.collar === true
      ? [
          collar("cape collar", outside, 0.003, false),
          collar("cape collar lining", lining, 0, true),
        ]
      : []),
    ...bothSides((sign, side) =>
      ball(
        `${side} cape clasp`,
        "chest",
        { swatch: "#d4af37" },
        stack.facing(sign * 0.034 * s, 1.374 * s, 0.006 * s),
        0.0085 * s,
        "metal",
      ),
    ),
  ];
}

/** A stick or a pole held in the right hand, from `low` to `high` on it. */
export const pole = (
  { rig, s }: Fitting,
  name: string,
  tint: Tint,
  low: number,
  high: number,
  radius: number,
  finish: AvatarFinish = "plastic",
): AvatarShape =>
  surface({
    name,
    bone: "rightHand",
    tint,
    finish,
    across: 9,
    along: 14,
    point: sweep(
      Array.from({ length: 6 }, (_, index) =>
        inHand(rig, [
          grip + 0.003 * noise(index * 1.7, 2),
          mix(low, high, index / 5),
          0.012 + 0.003 * noise(index * 1.7, 8),
        ]),
      ),
      [radius * s],
    ),
    shade: (_point, _u, v) => 0.94 + 0.1 * noise(v * 22, 3),
  });

/** Where something in the right fist is, from the palm. */
export const grip = 0.033;
export const inHand = (rig: Rig, [x, y, z]: Vec3): Vec3 =>
  add(rig.joints.rightHand, [x * rig.scale, y * rig.scale, z * rig.scale]);

/** A turned vessel standing in the right hand: `[radius, height]`, in metres. */
export const turnedInHand = (
  { rig }: Fitting,
  name: string,
  tint: Tint,
  profile: readonly (readonly [number, number])[],
  finish: AvatarFinish = "plastic",
): AvatarShape =>
  surface({
    name,
    bone: "rightHand",
    tint,
    finish,
    across: 18,
    along: (profile.length - 1) * 2,
    point: (u, v) => {
      const place = v * (profile.length - 1);
      const index = Math.min(Math.floor(place), profile.length - 2);
      const [from = [0, 0], to = [0, 0]] = profile.slice(index, index + 2);
      const radius = mix(from[0], to[0], place - index);
      return inHand(rig, [
        grip + 0.014 + Math.sin(angleAt(u)) * radius,
        -0.115 + mix(from[1], to[1], place - index),
        0.012 + Math.cos(angleAt(u)) * radius,
      ]);
    },
  });

/** A pointed ear, cupped in front, from the side of the head out to its tip. */
export const pointedEars = (
  { head, s }: Fitting,
  tint: Tint,
  inner: Tint,
  options: {
    readonly root: Vec3;
    readonly tip: Vec3;
    readonly wide: number;
    readonly finish?: AvatarFinish;
  },
): AvatarShape[] =>
  bothSides((sign, side) => {
    const place = ([x, y, z]: Vec3): Vec3 => [
      head.centre[0] + sign * x * s,
      head.centre[1] + y * s,
      head.centre[2] + z * s,
    ];
    const { root, tip, wide, finish = "skin" } = options;
    const bend: Vec3 = [
      mix(root[0], tip[0], 0.55) + 0.004,
      mix(root[1], tip[1], 0.45),
      mix(root[2], tip[2], 0.5) + 0.004,
    ];
    return [
      surface({
        name: `${side} pointed ear`,
        bone: "head",
        tint,
        finish,
        across: 12,
        along: 12,
        point: sweep(
          [place(root), place(bend), place(tip)],
          [wide * s, wide * 0.82 * s, 0.002 * s],
          { flat: 0.38 },
        ),
      }),
      surface({
        name: `${side} pointed ear inside`,
        bone: "head",
        tint: inner,
        finish: "skin",
        across: 10,
        along: 10,
        point: sweep(
          [root, bend, tip].map((at, index) =>
            place([
              index === 2 ? mix(bend[0], at[0], 0.75) : at[0],
              index === 2 ? mix(bend[1], at[1], 0.75) : at[1],
              at[2] + wide * 0.24,
            ]),
          ),
          [wide * 0.6 * s, wide * 0.5 * s, 0.001 * s],
          { flat: 0.3 },
        ),
        shade: () => 0.85,
      }),
    ];
  }).flat();

/** Curved claws at the tips of a hand's fingers. */
export const claws = (
  { rig, s }: Fitting,
  tint: Tint,
  long: number,
  finish: AvatarFinish = "plastic",
  hands: readonly ("left" | "right")[] = ["left", "right"],
): AvatarShape[] =>
  bothSides((sign, side) =>
    hands.includes(side)
      ? [0.026, 0.009, -0.008, -0.024].map((z, index) => {
          const wrist = rig.joints[side === "left" ? "leftHand" : "rightHand"];
          const reach = [0.092, 0.1, 0.095, 0.081][index] ?? 0.09;
          const at = (inwards: number, y: number, ahead: number): Vec3 =>
            add(wrist, [-sign * inwards * s, y * s, ahead * s]);
          return surface({
            name: `${side} claw ${String(index + 1)}`,
            bone: side === "left" ? "leftHand" : "rightHand",
            tint,
            finish,
            across: 6,
            along: 7,
            point: sweep(
              [
                at(0.0125, -reach + 0.006, z),
                at(0.0165, -reach - long * 0.5, z + 0.002),
                at(0.026, -reach - long, z + 0.004),
              ],
              [0.0052 * s, 0.0042 * s, 0.0006 * s],
              { flat: 0.6 },
            ),
          });
        })
      : [],
  ).flat();

/** A skull's face, in place of the Avatar's: sockets, a nose hole, cheekbones and teeth. */
export function skullFace(fit: Fitting, bone: Tint): AvatarShape[] {
  const dark: Tint = { swatch: "#17130f" };
  return [
    ...bothSides((sign, side) => [
      onFace(
        fit,
        `${side} eye socket`,
        dark,
        [sign * 0.0345, 0.008, -0.0075],
        [0.0225, 0.0235, 0.0135],
        "fabric",
        sign * -0.25,
      ),
      onFace(
        fit,
        `${side} nose hole`,
        dark,
        [sign * 0.0052, -0.029, -0.0055],
        [0.0056, 0.0115, 0.0075],
        "fabric",
        sign * 0.3,
      ),
      line(
        fit,
        `${side} cheekbone`,
        bone,
        [
          [sign * 0.03, -0.031],
          [sign * 0.053, -0.024],
          [sign * 0.07, -0.012],
        ],
        [0.004, 0.0075, 0.004],
        -0.001,
      ),
      line(
        fit,
        `${side} brow bone`,
        bone,
        [
          [sign * 0.012, 0.031],
          [sign * 0.034, 0.038],
          [sign * 0.056, 0.029],
        ],
        [0.004, 0.006, 0.003],
        -0.001,
      ),
    ]).flat(),
    line(
      fit,
      "jaw gap",
      dark,
      [
        [-0.034, -0.0595],
        [0, -0.0655],
        [0.034, -0.0595],
      ],
      [0.004, 0.0125, 0.004],
      0.0002,
      "fabric",
    ),
    ...[-1, 1].flatMap((row) =>
      Array.from({ length: 8 }, (_, index) => {
        const x = (index - 3.5) * 0.0076;
        return onFace(
          fit,
          `tooth ${String(index + 1)} ${row === 1 ? "above" : "below"}`,
          { swatch: "#f7f5f0" },
          [x, -0.0648 + row * 0.0056 + Math.abs(x) * 0.12, 0.0032],
          [0.0034, 0.0052, 0.0028],
        );
      }),
    ),
  ];
}
