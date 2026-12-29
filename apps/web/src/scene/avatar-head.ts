import type { Avatar } from "@ai-office/shared/avatar";

import type { Rig } from "./avatar-rig.ts";
import {
  add,
  bothSides,
  surface,
  type AvatarShape,
  type Tint,
} from "./avatar-shapes.ts";
import {
  angleAt,
  bell,
  clamp,
  curveThrough,
  mix,
  smoothstep,
  stackOf,
  sweep,
  wrap,
  type Section,
  type Stack,
  type SurfacePoint,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";

// An Avatar's head: a skull and jaw built from cross-sections for its face
// shape, with the brow, sockets, nose, cheeks, lips and chin sculpted into
// the front, and eyes with lids, lashes and irises set into it.

/** Each face's head against the average, and its lower face. */
const faceShapes: Readonly<
  Record<
    Avatar["face"],
    {
      readonly radii: Vec3;
      /** Half its width at the jaw's corners and at the chin, of the head's. */
      readonly jaw: number;
      readonly chin: number;
      /** How square its cross-section is. */
      readonly square: number;
    }
  >
> = {
  oval: { radii: [0.98, 1, 1], jaw: 0.8, chin: 0.44, square: 2.15 },
  round: { radii: [1.06, 0.96, 1.03], jaw: 0.92, chin: 0.52, square: 2.1 },
  square: { radii: [1.02, 0.98, 1], jaw: 0.94, chin: 0.6, square: 2.4 },
  heart: { radii: [1.04, 1, 1], jaw: 0.73, chin: 0.34, square: 2.15 },
  long: { radii: [0.94, 1.05, 0.99], jaw: 0.8, chin: 0.46, square: 2.2 },
};

/** The head as its parts see it. */
export interface Head {
  readonly centre: Vec3;
  readonly radii: Vec3;
  /** The bare skull, smooth, which hair and hats are fitted to. */
  readonly skull: Stack;
  /** The skull with its face sculpted into it. */
  readonly face: Stack;
  /** A feature's place on the face: metres across and up, on an average head. */
  readonly on: (x: number, y: number, lift?: number) => Vec3;
  /** An eye's centre, and its radius. */
  readonly eye: (sign: 1 | -1) => Vec3;
  readonly eyeRadius: number;
}

/** The skull's cross-sections, from the crown (1) to the chin (-1). */
function skullSections(
  centre: Vec3,
  radii: Vec3,
  { jaw, chin, square }: (typeof faceShapes)["oval"],
): Section[] {
  const lower = [-1, -0.9, -0.62, -0.3, 0];
  const width = curveThrough(lower, [chin * 0.45, chin, jaw, 0.95, 1]);
  const front = curveThrough(
    [-1, -0.93, -0.8, -0.5, -0.2, 0.1, 0.4],
    [0.66, 0.86, 0.93, 0.945, 0.95, 0.965, 0.93],
  );
  // Behind the jaw the skull tucks in to the nape, then under to the chin.
  const back = curveThrough(
    [-1, -0.88, -0.74, -0.56, -0.36, -0.12, 0.15],
    [-0.5, -0.24, 0.08, 0.5, 0.83, 0.98, 1],
  );
  const steps = 26;
  return Array.from({ length: steps + 1 }, (_, index) => {
    const t = Math.cos((index / steps) * Math.PI);
    const dome = Math.sqrt(Math.max(1 - Math.abs(t) ** 2.55, 0));
    return {
      y: centre[1] + t * radii[1],
      x: centre[0],
      z: centre[2],
      width: radii[0] * (t >= 0 ? dome : width(t)),
      front: radii[2] * (t >= 0.4 ? dome * 1.005 : front(t)),
      back: radii[2] * (t >= 0.15 ? dome : back(t)),
      square: mix(square, 2, smoothstep(0.2, 0.7, t)),
    };
  });
}

/** How far the face's features push it forwards at a place, in metres. */
function relief(avatar: Avatar, x: number, y: number): number {
  const strong =
    avatar.presentation === "male"
      ? 1
      : avatar.presentation === "female"
        ? 0.3
        : 0.6;
  const side = Math.abs(x);
  const spot = (
    [atX, atY]: readonly [number, number],
    [wide, high]: readonly [number, number],
  ) => bell(side - atX, wide) * bell(y - atY, high);
  // The nose: a ridge growing from between the eyes to its tip, cut off
  // below, with its wings either side.
  const down = clamp((0.016 - y) / 0.047);
  const ridge =
    y > -0.031
      ? mix(0.004, 0.0245, down ** 1.5) * smoothstep(0.034, 0.012, y)
      : 0.0245 * smoothstep(-0.0445, -0.031, y);
  return (
    ridge * bell(x, mix(0.0075, 0.0118, down)) +
    spot([0.0125, -0.0345], [0.0065, 0.0075]) * 0.0075 -
    spot([0.034, 0.01], [0.022, 0.0145]) * 0.0095 +
    spot([0.03, 0.034], [0.026, 0.0085]) * 0.0042 * strong +
    spot([0.052, -0.028], [0.022, 0.02]) * 0.0045 -
    spot([0.058, -0.062], [0.018, 0.022]) * 0.002 * strong +
    spot([0, -0.063], [0.026, 0.016]) * 0.0052 -
    spot([0, -0.0845], [0.02, 0.0065]) * 0.0035 +
    spot([0, -0.107], [0.021, 0.0135]) * 0.0065 * mix(0.7, 1.1, strong)
  );
}

export function headOf(avatar: Avatar, rig: Rig): Head {
  const shape = faceShapes[avatar.face];
  const s = rig.scale;
  const radii: Vec3 = [
    rig.head.radii[0] * shape.radii[0],
    rig.head.radii[1] * shape.radii[1],
    rig.head.radii[2] * shape.radii[2],
  ];
  const centre: Vec3 = [
    rig.head.centre[0],
    // The crown stays at the Avatar's height whatever the face's length.
    rig.height - radii[1],
    rig.head.centre[2],
  ];
  // Features spread with the face: wider on a round one, longer on a long.
  const spreadX = s * mix(1, shape.radii[0], 0.7);
  const spreadY = s * shape.radii[1];
  const sections = skullSections(centre, radii, shape);
  const skull = stackOf(sections);
  const face = stackOf(sections, (point, angle) => {
    const ahead = Math.cos(angle);
    if (ahead <= 0) {
      return point;
    }
    const push = relief(
      avatar,
      (point[0] - centre[0]) / spreadX,
      (point[1] - centre[1]) / spreadY,
    );
    return [
      point[0],
      point[1],
      point[2] + push * s * smoothstep(0, 0.35, ahead),
    ];
  });
  const eyeRadius = 0.0202 * s;
  return {
    centre,
    radii,
    skull,
    face,
    on: (x, y, lift = 0) =>
      face.facing(centre[0] + x * spreadX, centre[1] + y * spreadY, lift * s),
    eyeRadius,
    eye(sign) {
      const [x, y, z] = skull.facing(
        centre[0] + sign * 0.0335 * spreadX,
        centre[1] + 0.008 * spreadY,
      );
      return [x, y, z - eyeRadius * 0.86];
    },
  };
}

/** A point on a ball about `centre`: `turn` across it, `rise` up it. */
const onBall = (
  centre: Vec3,
  radius: number,
  turn: number,
  rise: number,
): Vec3 => [
  centre[0] + radius * Math.sin(turn) * Math.cos(rise),
  centre[1] + radius * Math.sin(rise),
  centre[2] + radius * Math.cos(turn) * Math.cos(rise),
];

/** A round patch on a ball, facing `turn` and `rise`: an iris, a pupil. */
const disc =
  (
    centre: Vec3,
    radius: number,
    size: number,
    turn = 0,
    rise = 0,
  ): SurfacePoint =>
  (u, v) => {
    const angle = angleAt(u);
    const out = v * size;
    return onBall(
      centre,
      radius,
      turn + out * Math.sin(angle),
      rise + out * Math.cos(angle),
    );
  };

/** Eyes are a warm hazel, so they show on every skin and at every size. */
const iris: Tint = { swatch: "#6b4426" };
const degrees = Math.PI / 180;

/** One eye: its white, iris, pupil and catchlight, its lids, lashes and brow. */
function eyeShapes(
  avatar: Avatar,
  rig: Rig,
  head: Head,
  sign: 1 | -1,
  side: "left" | "right",
): AvatarShape[] {
  const s = rig.scale;
  const centre = head.eye(sign);
  const r = head.eyeRadius;
  const feminine = avatar.presentation === "female";
  const base = { bone: "head", awayFrom: centre } as const;
  // The lids' edges, by how far across the eye they are: an almond, its
  // outer corner a little higher.
  const across = (turn: number) => clamp(turn / (66 * degrees), -1, 1);
  const upper = (turn: number) =>
    (mix(-2, feminine ? 34 : 29, Math.max(1 - across(turn) ** 2, 0) ** 0.62) +
      across(turn) * sign * 4) *
    degrees;
  const lower = (turn: number) =>
    (mix(-3, -27, Math.max(1 - across(turn) ** 2, 0) ** 0.7) +
      across(turn) * sign * 4) *
    degrees;
  const lid =
    (
      edge: (turn: number) => number,
      far: number,
      thick: number,
    ): SurfacePoint =>
    (u, v, _columns, rows) => {
      const turn = (u * 2 - 1) * 74 * degrees;
      const row = Math.round(v * rows);
      // Its edge has a thickness, turned in towards the eye.
      const down = clamp((row - 1) / (rows - 1));
      return onBall(
        centre,
        r * (row === 0 ? 1 : thick * (1 - 0.14 * down ** 2)),
        turn,
        mix(edge(turn), far * degrees, down),
      );
    };
  const lashAt = (turn: number, out: number): Vec3 =>
    onBall(
      centre,
      r * out,
      turn * degrees * sign,
      upper(turn * degrees * sign),
    );
  const lashes = [-58, -34, 0, 34, 58].map((turn) => lashAt(turn, 1.13));
  const outer = lashAt(62, 1.16);
  const brow = head.on;
  const heavy = avatar.presentation === "male" ? 1.2 : feminine ? 0.78 : 1;
  return [
    surface({
      ...base,
      name: `${side} eye white`,
      tint: "paper",
      finish: "plastic",
      across: 16,
      along: 5,
      point: disc(centre, r, 78 * degrees),
      // Shaded under the upper lid.
      shade: ([, y]) =>
        mix(0.98, 0.62, smoothstep(0.1, 0.75, (y - centre[1]) / r)),
    }),
    surface({
      ...base,
      name: `${side} eye`,
      tint: iris,
      finish: "plastic",
      across: 18,
      along: 3,
      point: disc(centre, r * 1.018, 33 * degrees, -sign * 2 * degrees),
      // Darker at its rim and above, lit from below.
      shade: ([, y], _u, v) =>
        (v > 0.9 ? 0.4 : 1) * mix(1.5, 0.75, clamp((y - centre[1]) / r + 0.5)),
    }),
    surface({
      ...base,
      name: `${side} pupil`,
      tint: "ink",
      finish: "plastic",
      across: 14,
      along: 2,
      point: disc(centre, r * 1.035, 17 * degrees, -sign * 2 * degrees),
    }),
    surface({
      ...base,
      name: `${side} catchlight`,
      tint: "paper",
      finish: "plastic",
      across: 8,
      along: 1,
      until: 1,
      point: disc(centre, r * 1.05, 7 * degrees, 9 * degrees, 12 * degrees),
      shade: () => 1.6,
    }),
    surface({
      ...base,
      name: `${side} upper lid`,
      tint: "skin",
      finish: "skin",
      across: 14,
      along: 6,
      point: lid(upper, 84, 1.1),
      shade: (_point, _u, v) => mix(0.8, 1, smoothstep(0, 0.4, v)),
    }),
    surface({
      ...base,
      name: `${side} lower lid`,
      tint: "skin",
      finish: "skin",
      across: 14,
      along: 5,
      point: lid(lower, -84, 1.045),
    }),
    surface({
      name: `${side} lashes`,
      bone: "head",
      tint: "ink",
      finish: "hair",
      across: 5,
      along: 10,
      point: sweep(
        feminine
          ? [...lashes, add(outer, [sign * 0.0035 * s, 0.0035 * s, -0.001 * s])]
          : lashes,
        [0.0008, 0.0014, 0.0017, 0.0017, 0.0015, 0.0004].map(
          (width) => width * s * (feminine ? 1.35 : 0.85),
        ),
      ),
    }),
    surface({
      name: `${side} brow`,
      bone: "head",
      tint:
        avatar.hairstyle === "bald"
          ? { mix: ["skin", "hair"], amount: 0.6 }
          : "hair",
      finish: "hair",
      across: 7,
      along: 10,
      point: sweep(
        [
          brow(sign * 0.0145, 0.0375, 0.0005),
          brow(sign * 0.026, 0.0435, 0.001),
          brow(sign * 0.042, 0.0455, 0.001),
          brow(sign * 0.0585, 0.0365, 0.0005),
        ],
        [0.0038, 0.0052, 0.0042, 0.0012].map((width) => width * s * heavy),
        { facing: [sign * 0.35, 0.1, 1], flat: 0.55 },
      ),
      shade: () => 0.85,
    }),
  ];
}

/** An ear: a bowl inside a rolled rim, laid back against the head. */
function ear(rig: Rig, head: Head, sign: 1 | -1, side: "left" | "right") {
  const s = rig.scale;
  const { centre, skull } = head;
  const y = centre[1] - 0.012 * s;
  const out = curveThrough(
    [0, 0.4, 0.66, 0.84, 0.94, 1],
    [0.0035, 0.004, 0.0085, 0.0135, 0.011, -0.012],
  );
  const at: Vec3 = [
    sign * (skull.section(y).width - 0.0035 * s),
    y,
    centre[2] - 0.008 * s,
  ];
  return surface({
    name: `${side} ear`,
    bone: "head",
    tint: "skin",
    finish: "skin",
    across: 16,
    along: 6,
    awayFrom: [centre[0], y, at[2]],
    point: (u, v) => {
      const angle = angleAt(u);
      const [up, ahead] = [Math.cos(angle), Math.sin(angle)];
      // Broad above, narrowing to the lobe.
      const deep = mix(0.0135, 0.0195, smoothstep(-0.9, 0.6, up));
      const z = ahead * v * deep;
      const height = up * v * 0.033;
      return [
        at[0] + sign * (out(v) - z * 0.42 - (ahead > 0.6 ? v * 0.003 : 0)) * s,
        at[1] + height * s,
        at[2] + (z - height * 0.14) * s,
      ];
    },
    shade: (_point, _u, v) => mix(0.72, 1, smoothstep(0.25, 0.8, v)),
  });
}

/** The head: skull, face, ears, eyes, brows and lips. */
export function headShapes(
  avatar: Avatar,
  rig: Rig,
  head: Head,
): AvatarShape[] {
  const s = rig.scale;
  const { centre, radii, face, on } = head;
  const feminine = avatar.presentation === "female";
  const full = feminine ? 1.18 : avatar.presentation === "male" ? 0.85 : 1;
  const lip: Tint = {
    blend: "skin",
    towards: "#a63a3a",
    amount: feminine ? 0.5 : 0.24,
  };
  const wholeHead = wrap(face);
  return [
    surface({
      name: "head",
      bone: "head",
      tint: "skin",
      finish: "skin",
      across: 54,
      along: 40,
      // Its rows gather over the face and its columns in front, where the
      // features are.
      point: (u, v, across, along) => {
        const front = u * 2 - 1;
        const gathered = 0.5 + 0.5 * Math.sign(front) * Math.abs(front) ** 1.35;
        const row = v + Math.sin(2 * Math.PI * v) * 0.035;
        return wholeHead(gathered, poleEased(row), across, along);
      },
      // Soft shade in the sockets, under the nose, the lip and the jaw.
      shade: ([x, y, z]) => {
        const ahead = z - centre[2];
        const up = (y - centre[1]) / s;
        const side = Math.abs(x) / s;
        if (ahead < 0) {
          return mix(1, 0.8, smoothstep(-0.03, -0.1, up));
        }
        return (
          1 -
          0.2 * bell(side - 0.034, 0.02) * bell(up - 0.012, 0.014) -
          0.2 * bell(side, 0.014) * bell(up + 0.047, 0.006) -
          0.14 * bell(side, 0.016) * bell(up + 0.086, 0.006) -
          0.3 * smoothstep(-0.112, -0.133, up)
        );
      },
    }),
    ...bothSides((sign, side) => ear(rig, head, sign, side)),
    ...bothSides((sign, side) =>
      eyeShapes(avatar, rig, head, sign, side),
    ).flat(),
    ...bothSides((sign, side) => ({
      name: `${side} nostril`,
      kind: "ellipsoid" as const,
      bone: "head" as const,
      tint: { blend: "skin", towards: "#2a0f0c", amount: 0.6 } as const,
      finish: "skin" as const,
      detail: "tiny" as const,
      until: 1 as const,
      at: add(on(sign * 0.0065, -0.0405), [0, 0, -0.0008 * s]),
      rotation: [0.5, 0, sign * 0.4] as Vec3,
      radii: [0.0034 * s, 0.0018 * s, 0.0022 * s] as Vec3,
    })),
    surface({
      name: "upper lip",
      bone: "head",
      tint: lip,
      finish: "skin",
      across: 7,
      along: 14,
      point: sweep(
        [
          on(-0.0235, -0.0598, -0.0004),
          on(-0.014, -0.0602),
          on(-0.0045, -0.0578, 0.0004),
          on(0, -0.0588, 0.0004),
          on(0.0045, -0.0578, 0.0004),
          on(0.014, -0.0602),
          on(0.0235, -0.0598, -0.0004),
        ],
        [0.0008, 0.0028, 0.0038, 0.0034, 0.0038, 0.0028, 0.0008].map(
          (width) => width * s * full,
        ),
        { flat: 0.75 },
      ),
      shade: () => 0.88,
    }),
    surface({
      name: "lower lip",
      bone: "head",
      tint: lip,
      finish: "skin",
      across: 7,
      along: 12,
      point: sweep(
        [
          on(-0.0225, -0.0615, -0.0004),
          on(-0.012, -0.0668),
          on(0, -0.0688, 0.0005),
          on(0.012, -0.0668),
          on(0.0225, -0.0615, -0.0004),
        ],
        [0.0008, 0.0035, 0.0048, 0.0035, 0.0008].map(
          (width) => width * s * full,
        ),
        { flat: 0.8 },
      ),
    }),
    surface({
      name: "mouth",
      bone: "head",
      tint: { blend: "skin", towards: "#2a0f0c", amount: 0.72 },
      finish: "skin",
      across: 4,
      along: 12,
      point: sweep(
        [
          on(-0.0262, -0.0582, 0.0002),
          on(-0.013, -0.0622, 0.0026),
          on(0, -0.0628, 0.0036),
          on(0.013, -0.0622, 0.0026),
          on(0.0262, -0.0582, 0.0002),
        ],
        [0.0007, 0.0011, 0.0011, 0.0011, 0.0007].map((width) => width * s),
      ),
    }),
    surface({
      name: "neck",
      bone: "neck",
      tint: "skin",
      finish: "skin",
      across: 20,
      along: 7,
      weights: ([, y]) => {
        const up = smoothstep(
          rig.joints.neck[1] - 0.02 * s,
          rig.joints.head[1] + 0.02 * s,
          y,
        );
        const low = smoothstep(
          rig.joints.neck[1] - 0.05 * s,
          rig.joints.neck[1] + 0.02 * s,
          y,
        );
        return [
          ["chest", 1 - low],
          ["neck", low * (1 - up)],
          ["head", low * up],
        ];
      },
      point: wrap(neckStack(avatar, rig)),
      // The jaw's shade falls on it.
      shade: ([, y]) =>
        mix(1, 0.72, smoothstep(1.39 * s, centre[1] - radii[1] * 0.8, y)),
    }),
  ];
}

/** Rows spaced so the crown and the chin close smoothly. */
const poleEased = (v: number) => (1 - Math.cos(clamp(v) * Math.PI)) / 2;

/** The neck, from inside the shoulders to inside the skull. */
export function neckStack(avatar: Avatar, rig: Rig): Stack {
  const s = rig.scale;
  const thick =
    (avatar.presentation === "male"
      ? 1.1
      : avatar.presentation === "female"
        ? 0.88
        : 1) * mix(1, rig.build.limbs, 0.5);
  const at = (
    y: number,
    width: number,
    front: number,
    back: number,
    z = 0,
  ) => ({
    y: y * s,
    width: width * s * thick,
    front: front * s * thick,
    back: back * s * thick,
    z: z * s,
  });
  return stackOf([
    at(1.33, 0.082, 0.05, 0.066, -0.006),
    at(1.365, 0.063, 0.047, 0.058, -0.004),
    at(1.4, 0.0535, 0.047, 0.052, -0.002),
    at(1.45, 0.05, 0.047, 0.05, 0),
    at(1.53, 0.051, 0.048, 0.052, 0),
  ]);
}
