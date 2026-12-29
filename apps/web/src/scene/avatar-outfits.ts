import type { Avatar } from "@ai-office/shared/avatar";

import {
  armWeights,
  bareArm,
  bareLegs,
  clothWeights,
  creased,
  legWeights,
  shoes,
  torsoShade,
  type Body,
  type Footwear,
} from "./avatar-body.ts";
import {
  bothSides,
  limbBones,
  surface,
  type AvatarFinish,
  type AvatarLod,
  type AvatarShape,
  type Tint,
} from "./avatar-shapes.ts";
import {
  angleAt,
  bell,
  clamp,
  curveThrough,
  mix,
  panel,
  shell,
  smoothstep,
  stackOf,
  sweep,
  wrap,
  type PanelRow,
  type Stack,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";

// The wardrobe: every outfit of the Avatar Editor, cut from the Avatar's
// own body (avatar-body.ts) so it fits whoever wears it, in its two
// colours. Garments are layers: a top with a neckline, a jacket open over
// it, sleeves, trousers or a skirt, shoes, and the trims that make each
// what it is: collars, lapels, pockets, zips, buttons and stripes.

const paper: Tint = "paper";
/** A jacket's buttons, and leather belts: the darkest outfit swatch. */
const dark: Tint = { swatch: "#2b2b2b" };

/** A cloth: its colour, and how it is made. */
export interface Cloth {
  readonly tint: Tint;
  readonly finish: AvatarFinish;
}

/** The tailor for one Avatar: each method cuts one kind of garment part. */
export function tailor(body: Body) {
  const { rig, torso, heights } = body;
  const s = rig.scale;
  const weights = clothWeights(rig);
  const shade = torsoShade(rig);
  const { waist, neck } = heights;
  /** Cloth over the torso, with soft creases at the waist. */
  const worn = (depth: number, seed: number) =>
    creased(torso, waist, depth * s, seed, s);

  /** A neckline round the neck, dipping in front by `dip` metres, in a point or a scoop. */
  const neckline =
    (dip = 0.012, point = false, high = 0) =>
    (angle: number) => {
      const ahead = Math.max(Math.cos(angle), 0);
      const shape = point
        ? clamp(1 - Math.abs(angle) / 0.62)
        : smoothstep(0.25, 1, ahead);
      return neck + (high - dip * shape) * s;
    };

  /** A top over the whole torso. */
  const top = (
    name: string,
    cloth: Cloth,
    options: {
      readonly neck?: (angle: number) => number;
      readonly hem?: number;
      readonly lift?: number;
      readonly crease?: number;
      readonly gap?: (y: number) => number;
      readonly on?: Stack;
      readonly across?: number;
      readonly along?: number;
      readonly shade?: (point: Vec3, u: number, v: number) => number;
    } = {},
  ): AvatarShape =>
    surface({
      name,
      bone: "chest",
      ...cloth,
      across: options.across ?? 40,
      along: options.along ?? 22,
      weights,
      shade: options.shade ?? shade,
      point: shell(options.on ?? worn(options.crease ?? 0.0045, 1), {
        top: options.neck ?? neckline(),
        bottom: () => options.hem ?? heights.hem,
        lift: (options.lift ?? 0.003) * s,
        ...(options.gap === undefined ? {} : { gap: options.gap }),
        thick: 0.005 * s,
      }),
    });

  /** A band round the body at a height: a ribbed hem, a belt. */
  const band = (
    name: string,
    cloth: Cloth,
    y: number,
    high: number,
    lift: number,
    on: Stack = torso,
  ): AvatarShape =>
    surface({
      name,
      bone: "hips",
      ...cloth,
      // As many turns as a top has, so it lies outside it at every LOD.
      across: 40,
      along: 7,
      weights,
      shade: (_point, _u, v) => mix(0.88, 1, Math.sin(Math.PI * clamp(v))),
      point: (u, v, _across, along) => {
        const row = Math.round(v * along);
        const bulge = Math.sin(Math.PI * clamp(v)) ** 0.5;
        return on.point(
          angleAt(u),
          mix(y + high / 2, y - high / 2, v),
          (row === 0 || row === along ? -0.004 : mix(lift * 0.7, lift, bulge)) *
            s,
        );
      },
    });

  /** Trims lie on the garment: `on` is what they are cut to. */
  const trim = (
    name: string,
    cloth: Cloth,
    rows: readonly PanelRow[],
    lift: number,
    options: {
      readonly on?: Stack;
      readonly across?: number;
      readonly along?: number;
      readonly until?: AvatarLod;
      readonly back?: boolean;
    } = {},
  ): AvatarShape => {
    const middle = rows[Math.floor(rows.length / 2)]?.y ?? waist;
    return surface({
      name,
      bone: "chest",
      ...cloth,
      across: options.across ?? 6,
      along: options.along ?? 8,
      weights,
      awayFrom: [0, middle, 0],
      ...(options.until === undefined ? {} : { until: options.until }),
      point: panel(
        options.on ?? worn(0.0045, 1),
        rows.map((row) => ({
          y: row.y * s,
          left: row.left * s,
          right: row.right * s,
        })),
        lift * s,
        options.back,
      ),
      shade: (_point, u, v) => (Math.min(u, 1 - u, v, 1 - v) < 0.001 ? 0.7 : 1),
    });
  };

  /** Buttons down a line, `x` across from the middle. */
  const buttons = (
    tint: Tint,
    from: number,
    to: number,
    count: number,
    {
      x = 0,
      lift = 0.006,
      size = 0.0055,
      finish = "plastic",
    }: {
      readonly x?: number;
      readonly lift?: number;
      readonly size?: number;
      readonly finish?: AvatarFinish;
    } = {},
  ): AvatarShape[] =>
    Array.from({ length: count }, (_, index) => {
      const y = mix(from, to, count === 1 ? 0 : index / (count - 1));
      const at = torso.facing(x * s, y * s, lift * s);
      return {
        name: `button ${String(index + 1)}`,
        kind: "ellipsoid" as const,
        bone: y > 1.15 ? ("chest" as const) : ("spine" as const),
        weights,
        tint,
        finish,
        detail: "tiny" as const,
        until: 1 as const,
        at,
        radii: [size * s, size * s, size * 0.45 * s] as Vec3,
      };
    });

  /** Sleeves: long to the wrist, or short, with a turned hem or a cuff. */
  const sleeves = (
    cloth: Cloth,
    options: {
      readonly to?: number;
      /** Where it starts, when a jacket's sleeve hides the rest. */
      readonly from?: number;
      readonly lift?: number;
      readonly crease?: number;
      readonly flare?: number;
      readonly cuff?: Cloth;
      readonly stripe?: Tint;
    } = {},
  ): AvatarShape[] => {
    const end = (options.to ?? 0.812) * s;
    const long = end < 1 * s;
    const lift = (options.lift ?? 0.005) * s;
    return bothSides((sign, side) => {
      const bare = body.arm(side, sign);
      const elbow = rig.joints[limbBones[side].Forearm][1];
      const loose = creased(
        bare,
        elbow,
        (options.crease ?? 0.007) * s,
        sign * 3,
        s,
      );
      const flared: Stack = {
        ...loose,
        point: (angle, y, extra = 0) =>
          loose.point(
            angle,
            y,
            extra +
              (options.flare ?? 0) * s * smoothstep(end + 0.1 * s, end, y),
          ),
      };
      const arm = limbBones[side];
      const shared = {
        bone: arm.UpperArm,
        weights: armWeights(rig, side),
      };
      return [
        surface({
          ...shared,
          ...cloth,
          name: `${side} sleeve`,
          across: 20,
          along: Math.max(
            5,
            Math.round((((options.from ?? 1.36) * s - end) / s) * 42) + 2,
          ),
          point: wrap(flared, {
            from: end,
            lift,
            ...(options.from === undefined
              ? { roundTop: 0.026 * s }
              : { to: options.from * s }),
            hem: 0.004 * s,
          }),
          // Darker on the inside, against the body.
          shade: ([x]) =>
            mix(
              1,
              0.8,
              smoothstep(0, 0.05 * s, sign * (rig.joints[arm.UpperArm][0] - x)),
            ),
        }),
        ...(options.cuff === undefined
          ? []
          : [
              surface({
                ...shared,
                ...options.cuff,
                name: `${side} cuff`,
                across: 20,
                along: 6,
                point: (u, v, _across, along) => {
                  const row = Math.round(v * along);
                  const high = (long ? 0.034 : 0.016) * s;
                  return flared.point(
                    angleAt(u),
                    mix(end + high * 0.7, end - high * 0.3, v),
                    row === 0 || row === along ? lift * 0.2 : lift + 0.0022 * s,
                  );
                },
              }),
            ]),
        ...(options.stripe === undefined
          ? []
          : [
              surface({
                ...shared,
                name: `${side} sleeve stripe`,
                tint: options.stripe,
                finish: "fabric",
                across: 3,
                along: 26,
                awayFrom: [
                  rig.joints[arm.UpperArm][0],
                  elbow,
                  rig.joints[arm.UpperArm][2],
                ],
                point: (u, v) =>
                  flared.point(
                    (sign * Math.PI) / 2 + (u - 0.5) * 0.5,
                    mix(1.335 * s, end + 0.03 * s, v),
                    lift + (u === 0 || u === 1 ? -0.001 : 0.0018) * s,
                  ),
              }),
            ]),
      ];
    }).flat();
  };

  /** Trousers: a seat and two legs, breaking over the shoes. */
  const trousers = (
    cloth: Cloth,
    options: {
      readonly loose?: number;
      /** Worn over a tucked-in top, with a waistband showing; else under it. */
      readonly tucked?: boolean;
      readonly belt?: Tint;
      readonly stripe?: Tint;
      readonly turnUp?: boolean;
      readonly gathered?: boolean;
      /** How low the legs reach: short of a boot worn over them. */ readonly to?: number;
    } = {},
  ): AvatarShape[] => {
    const loose = options.loose ?? 0.009;
    const hem = (options.to ?? 0.058) * s;
    const tucked = options.tucked === true || options.belt !== undefined;
    const rise = (tucked ? 1.03 : 0.94) * s;
    return [
      surface({
        name: "pelvis",
        bone: "hips",
        ...cloth,
        across: 32,
        along: 10,
        weights: ([, y]) => {
          const up = smoothstep(rig.joints.spine[1] - 0.03 * s, 1.06 * s, y);
          return [
            ["hips", 1 - up],
            ["spine", up],
          ];
        },
        point: wrap(torso, {
          to: rise,
          from: heights.crotch,
          lift: (tucked ? 0.0075 : -0.0005) * s,
          roundBottom: 0.05 * s,
        }),
        shade: ([x, y]) =>
          1 - 0.3 * smoothstep(0.86 * s, 0.79 * s, y) * bell(x / s, 0.06),
      }),
      ...(options.belt === undefined
        ? []
        : [
            band(
              "belt",
              { tint: options.belt, finish: "leather" },
              1.012 * s,
              0.032 * s,
              0.0125,
            ),
            trim(
              "belt buckle",
              { tint: "metal-light", finish: "metal" },
              [
                { y: 1.031, left: -0.019, right: 0.019 },
                { y: 0.993, left: -0.019, right: 0.019 },
              ],
              0.0165,
              { on: torso, along: 4, until: 1 },
            ),
          ]),
      ...bothSides((sign, side) => {
        const bare = body.leg(side, sign);
        const knee = rig.joints[limbBones[side].Shin][1];
        const joint = rig.joints[limbBones[side].Thigh];
        // Straight below the knee, hanging clear of the calf, and creased
        // where it breaks over the shoe.
        const straight = stackOf(
          [
            0.945, 0.895, 0.85, 0.79, 0.72, 0.6, 0.5, 0.42, 0.32, 0.2, 0.12,
            0.058,
          ].map((height) => {
            const y = height * s;
            const at = bare.section(y);
            const down = smoothstep(0.52, 0.2, height);
            const hang =
              (options.gathered === true && height < 0.1 ? 0.044 : 0.053) * s;
            // Flush with the seat, which stands off a tucked-in shirt.
            const seat =
              (tucked ? 0.0035 : 0) * s * smoothstep(0.76, 0.86, height);
            const wide = (half: number) =>
              seat +
              mix(
                half + loose * s * smoothstep(0.86, 0.76, height),
                Math.max(half, hang) + loose * s * 0.35,
                down,
              );
            return {
              ...at,
              width: wide(at.width),
              front:
                wide(at.front) + 0.013 * s * smoothstep(0.17, 0.06, height),
              back: wide(at.back),
            };
          }),
        );
        const cut = creased(
          creased(straight, knee, 0.0065 * s, sign * 5 + 1, s),
          0.1 * s,
          0.006 * s,
          sign * 7,
          s * 0.7,
        );
        const shared = {
          bone: limbBones[side].Thigh,
          weights: legWeights(rig, side),
        };
        return [
          surface({
            ...shared,
            ...cloth,
            name: `${side} trouser leg`,
            across: 20,
            along: 25,
            point: wrap(cut, {
              from: hem,
              roundTop: 0.045 * s,
              hem: 0.004 * s,
            }),
            // Darker between the legs.
            shade: ([x, y]) =>
              mix(
                1,
                0.74,
                smoothstep(0.02 * s, 0.07 * s, sign * (joint[0] - x)) *
                  smoothstep(0.45 * s, 0.8 * s, y),
              ),
          }),
          ...(options.turnUp === true || options.gathered === true
            ? [
                surface({
                  ...shared,
                  ...cloth,
                  name: `${side} trouser cuff`,
                  across: 22,
                  along: 5,
                  point: (u, v, _across, along) => {
                    const row = Math.round(v * along);
                    return cut.point(
                      angleAt(u),
                      mix(hem + 0.036 * s, hem - 0.002 * s, v),
                      (row === 0 || row === along ? -0.001 : 0.0045) * s,
                    );
                  },
                  shade: () => 0.93,
                }),
              ]
            : []),
          ...(options.stripe === undefined
            ? []
            : [
                surface({
                  ...shared,
                  name: `${side} trouser stripe`,
                  tint: options.stripe,
                  finish: "fabric",
                  across: 3,
                  along: 30,
                  awayFrom: [joint[0], knee, joint[2]],
                  point: (u, v) =>
                    cut.point(
                      (sign * Math.PI) / 2 + (u - 0.5) * 0.42,
                      mix(0.9 * s, hem + 0.04 * s, v),
                      (u === 0 || u === 1 ? -0.001 : 0.002) * s,
                    ),
                }),
              ]),
        ];
      }).flat(),
    ];
  };

  /** A skirt from the waist to `hem`, `wide` at it, falling in folds. */
  const skirt = (
    cloth: Cloth,
    options: {
      readonly hem: number;
      readonly wide: number;
      readonly folds: number;
      readonly deep: number;
    },
  ): AvatarShape => {
    const waistAt = 1.045;
    const at = torso.section(waistAt * s);
    const wide = options.wide * s * rig.build.hips;
    /** Clear of the hips and legs, and never narrower than its own line. */
    const clear = (height: number, line: number) => {
      const { width, front, back, z = 0 } = body.around(height * s);
      return {
        y: height * s,
        z,
        width: Math.max(width + 0.012 * s, line),
        front: Math.max(front + 0.014 * s, line * 0.72),
        back: Math.max(back + 0.012 * s, line * 0.74),
        square: 2.1,
      };
    };
    const cut = stackOf(
      [
        {
          ...at,
          y: waistAt * s,
          width: at.width + 0.0085 * s,
          front: at.front + 0.0085 * s,
          back: at.back + 0.0085 * s,
          square: 2.1,
        },
        clear(0.95, mix(at.width, wide, 0.25)),
        clear(0.86, mix(at.width, wide, 0.5)),
        clear(options.hem, wide),
      ],
      ([x, y, z], angle) => {
        const down = smoothstep(0.98 * s, options.hem * s, y);
        const fold = Math.cos(angle * options.folds) * options.deep * down;
        return [x * (1 + fold), y, z * (1 + fold)];
      },
    );
    return surface({
      name: "skirt",
      bone: "hips",
      ...cloth,
      across: 60,
      along: 14,
      weights,
      point: shell(cut, {
        top: () => waistAt * s,
        bottom: () => options.hem * s,
        thick: 0.006 * s,
      }),
      shade: ([, y], u) =>
        mix(
          1,
          0.86 + 0.14 * Math.cos(angleAt(u) * options.folds),
          smoothstep(0.98 * s, options.hem * s, y),
        ),
    });
  };

  /** The neck's base ring, that collars stand on: a point round it, `out` from the neck and `up` it. */
  const collarAt = (angle: number, out: number, up: number): Vec3 => {
    const ahead = Math.cos(angle);
    const wide = (0.0615 + out) * mix(1, rig.build.limbs, 0.5) * s;
    return [
      Math.sin(angle) * wide,
      neck + (up - 0.017 * ahead - 0.004) * s,
      -0.006 * s + ahead * wide * 0.98,
    ];
  };

  /** A ribbed ring round a neckline. */
  const neckBand = (
    cloth: Cloth,
    line: (angle: number) => number,
    thick = 0.0065,
  ): AvatarShape =>
    surface({
      name: "collar",
      bone: "chest",
      ...cloth,
      across: 6,
      along: 28,
      weights,
      point: sweep(
        Array.from({ length: 25 }, (_, index) => {
          const angle = (index / 24) * Math.PI * 2;
          const turned = angle > Math.PI ? angle - Math.PI * 2 : angle;
          return torso.point(turned, line(turned), 0.0035 * s);
        }),
        [thick * s],
        { loop: true, facing: [0, 1, 0], flat: 1.15 },
      ),
    });

  /** A folded collar: a stand round the neck, turned down to two points. */
  const foldedCollar = (
    cloth: Cloth,
    options: {
      readonly gap?: number;
      readonly points?: number;
      readonly on?: number;
    } = {},
  ): AvatarShape => {
    const gap = options.gap ?? 0.2;
    const points = options.points ?? 0.05;
    const on = options.on ?? 0;
    return surface({
      name: "collar",
      bone: "chest",
      ...cloth,
      across: 28,
      along: 8,
      weights,
      awayFrom: [0, neck, 0],
      point: (u, v) => {
        const angle = mix(gap, 2 * Math.PI - gap, u);
        const front = bell(Math.min(angle, 2 * Math.PI - angle) - gap, 0.42);
        // Up the inside, over the fold, and down the outside to its edge.
        const drop = mix(0.031, points, front);
        const out = curveThrough(
          [0, 0.28, 0.42, 0.58, 1],
          [0.001, 0.0015, 0.0045, 0.009, 0.021 + front * 0.006],
        )(v);
        const up = curveThrough(
          [0, 0.28, 0.42, 0.58, 1],
          [0.0, 0.026, 0.031, 0.027, 0.027 - drop],
        )(v);
        const [x, y, z] = collarAt(angle, out + on, up);
        // The points fall forwards over the chest.
        const ahead = Math.max(Math.cos(angle), 0);
        return [x, y, z + ahead * v ** 2 * 0.016 * s];
      },
      shade: (_point, _u, v) => mix(0.72, 1, smoothstep(0.3, 0.55, v)),
    });
  };

  /** A tall collar: a stand-up one, or a roll neck folded over itself. */
  const standCollar = (
    cloth: Cloth,
    options: {
      readonly high: number;
      readonly roll?: boolean;
      readonly gap?: number;
      readonly out?: number;
    },
  ): AvatarShape => {
    const { high, roll = false, gap = 0, out = 0.002 } = options;
    return surface({
      name: "collar",
      bone: "chest",
      ...cloth,
      across: 26,
      along: roll ? 11 : 8,
      weights: ([, y]) => {
        const up = 0.5 * smoothstep(neck, neck + high * s, y);
        return [
          ["chest", 1 - up],
          ["neck", up],
        ];
      },
      ...(gap > 0 ? { awayFrom: [0, neck, 0] as Vec3 } : {}),
      point: (u, v) => {
        const angle = gap > 0 ? mix(gap, 2 * Math.PI - gap, u) : angleAt(u);
        const profile = roll
          ? {
              out: curveThrough(
                [0, 0.3, 0.42, 0.55, 0.75, 0.92, 1],
                [-0.008, -0.006, -0.002, 0.004, 0.0065, 0.006, 0.001],
              )(v),
              up: curveThrough(
                [0, 0.3, 0.42, 0.55, 0.75, 0.92, 1],
                [
                  high * 0.6,
                  high * 0.96,
                  high,
                  high * 0.92,
                  high * 0.4,
                  high * 0.06,
                  0,
                ],
              )(v),
            }
          : {
              out: curveThrough(
                [0, 0.3, 0.45, 0.6, 1],
                [-0.003, -0.002, 0.0005, 0.003, 0.0065],
              )(v),
              up: curveThrough(
                [0, 0.3, 0.45, 0.6, 1],
                [high * 0.5, high * 0.95, high, high * 0.95, -0.012],
              )(v),
            };
        return collarAt(angle, profile.out + out, profile.up);
      },
      shade: (_point, _u, v) => mix(0.68, 1, smoothstep(0.3, 0.55, v)),
    });
  };

  /** A tie: its knot at the collar and its blade down the shirt. */
  const tie = (tint: Tint, on: Stack): AvatarShape[] => [
    trim(
      "tie",
      { tint, finish: "fabric" },
      [
        { y: 1.362, left: -0.0115, right: 0.0115 },
        { y: 1.25, left: -0.019, right: 0.019 },
        { y: 1.09, left: -0.026, right: 0.026 },
        { y: 1.052, left: -0.003, right: 0.003 },
      ],
      0.0075,
      { on, along: 14 },
    ),
    surface({
      name: "tie knot",
      bone: "chest",
      tint,
      finish: "fabric",
      across: 9,
      along: 7,
      weights,
      point: sweep(
        [collarAt(0, 0.013, 0.024), collarAt(0, 0.021, -0.014)],
        [0.017 * s, 0.0115 * s],
        { flat: 0.6 },
      ),
      shade: () => 0.92,
    }),
  ];

  /** The shirt's front: a placket and its buttons. */
  const placket = (
    cloth: Cloth,
    to: number,
    buttonTint: Tint,
    on: Stack,
  ): AvatarShape[] => [
    trim(
      "button placket",
      cloth,
      [
        { y: 1.358, left: -0.0125, right: 0.0125 },
        { y: to, left: -0.0125, right: 0.0125 },
      ],
      0.0055,
      { on, across: 4, along: 16 },
    ),
    ...buttons(
      buttonTint,
      1.335,
      to + 0.025,
      Math.max(2, Math.round((1.335 - to) / 0.055)),
      { size: 0.0042, lift: 0.0075 },
    ),
  ];

  /** A patch or welt pocket, its middle at (`x`, `y`). */
  const pocket = (
    name: string,
    cloth: Cloth,
    [x, y]: readonly [number, number],
    [wide, high]: readonly [number, number],
    lift: number,
    on?: Stack,
  ): AvatarShape =>
    trim(
      name,
      cloth,
      [
        { y: y + high / 2, left: x - wide / 2, right: x + wide / 2 },
        { y: y - high * 0.3, left: x - wide / 2, right: x + wide / 2 },
        { y: y - high / 2, left: x - wide * 0.42, right: x + wide * 0.42 },
      ],
      lift,
      { along: 6, ...(on === undefined ? {} : { on }) },
    );

  /** A jacket's front edges: how far each stands from the middle, by height. */
  const opening = (heightsAt: readonly number[], widths: readonly number[]) => {
    const curve = curveThrough(heightsAt, widths);
    return (y: number) => curve(y / s) * s;
  };

  /**
   * A jacket over a top: open down the front, longer than the body's hem
   * when `hem` is, and standing `lift` off it.
   */
  const jacket = (
    name: string,
    cloth: Cloth,
    options: {
      readonly hem: number;
      readonly lift: number;
      readonly gap: (y: number) => number;
      readonly flare?: number;
      readonly neck?: (angle: number) => number;
      readonly crease?: number;
    },
  ): { readonly shape: AvatarShape; readonly on: Stack } => {
    const long = options.hem * s < 0.82 * s;
    // Below the seat a coat hangs straight, clear of the legs.
    const sections = [
      1.41, 1.388, 1.362, 1.33, 1.285, 1.21, 1.12, 1.04, 0.95, 0.88,
    ].map((height) => body.around(height * s));
    const low = Math.min(options.hem, 0.82);
    const seat = body.around(low * s);
    const flare = (options.flare ?? 0.004) * s;
    const cut = stackOf(
      [
        ...sections.map((section) => ({
          ...section,
          // A jacket skims the waist.
          width: section.width + 0.006 * s * bell(section.y / s - 1.05, 0.07),
        })),
        {
          ...seat,
          y: low * s,
          width: seat.width + flare,
          front: seat.front + flare * (long ? 1 : 0.6),
          back: seat.back + flare,
        },
      ],
      ([x, y, z], angle) => {
        // Over the chest it follows the body's own shape.
        return [x, y, z + body.relief(x, y, angle)];
      },
    );
    const on = creased(cut, waist, (options.crease ?? 0.004) * s, 2, s);
    return {
      on,
      shape: top(name, cloth, {
        on,
        hem: options.hem * s,
        lift: options.lift,
        gap: options.gap,
        neck: options.neck ?? neckline(0.004),
        across: 44,
        along: long ? 28 : 23,
      }),
    };
  };

  /** Lapels: from the back of the neck down to where the jacket closes. */
  const lapels = (
    cloth: Cloth,
    on: Stack,
    gap: (y: number) => number,
    options: {
      readonly to: number;
      readonly wide: number;
      readonly lift: number;
      readonly notch?: number;
    },
  ): AvatarShape[] =>
    bothSides((sign, side) => {
      const { to, wide, lift, notch = 1.268 } = options;
      const edge = (y: number) => gap(y * s) / s - 0.002;
      const row = (y: number, reach: number): PanelRow => ({
        y,
        left: sign === 1 ? edge(y) : -edge(y) - reach,
        right: sign === 1 ? edge(y) + reach : -edge(y),
      });
      return [
        trim(
          `${side} lapel`,
          cloth,
          [
            row(notch + 0.012, wide * 0.72),
            row(notch - 0.004, wide),
            row(mix(notch, to, 0.5), wide * 0.72),
            row(to, 0.003),
          ],
          lift + 0.0035,
          { on, along: 14, across: 7 },
        ),
        trim(
          `${side} collar leaf`,
          cloth,
          [
            row(1.378, wide * 0.34),
            row(1.32, wide * 0.72),
            row(notch + 0.0145, wide * 0.9),
          ],
          lift + 0.0042,
          { on, along: 8, across: 6 },
        ),
      ];
    })
      .flat()
      .concat(
        // The collar runs on round the back of the neck, turned down.
        foldedCollar(cloth, {
          gap: 0.72,
          points: 0.036,
          on: 0.006 + options.lift * 0.5,
        }),
      );

  /** A zip down the middle, its teeth and its pull. */
  const zip = (
    on: Stack,
    from: number,
    to: number,
    lift: number,
    x = 0,
  ): AvatarShape[] => [
    trim(
      "zip",
      { tint: "metal-light", finish: "metal" },
      [
        { y: from, left: x - 0.0035, right: x + 0.0035 },
        { y: to, left: x - 0.0035, right: x + 0.0035 },
      ],
      lift,
      { on, across: 3, along: 18, until: 1 },
    ),
    trim(
      "zip pull",
      { tint: "metal-dark", finish: "metal" },
      [
        { y: from - 0.004, left: x - 0.005, right: x + 0.005 },
        { y: from - 0.03, left: x - 0.0035, right: x + 0.0035 },
      ],
      lift + 0.003,
      { on, across: 4, along: 5, until: 0 },
    ),
  ];

  return {
    s,
    body,
    heights,
    worn,
    neckline,
    top,
    band,
    trim,
    buttons,
    sleeves,
    trousers,
    skirt,
    neckBand,
    foldedCollar,
    standCollar,
    collarAt,
    tie,
    placket,
    pocket,
    opening,
    jacket,
    lapels,
    zip,
  };
}

/** The skin a low neckline shows: the top of the chest. */
const yoke = (
  body: Body,
  from: number,
  cloth: Cloth = { tint: "skin", finish: "skin" },
): AvatarShape =>
  surface({
    name: "yoke",
    bone: "chest",
    ...cloth,
    across: 28,
    along: 6,
    weights: clothWeights(body.rig),
    point: wrap(body.torso, {
      to: 1.4 * body.rig.scale,
      from: from * body.rig.scale,
      lift: -0.003 * body.rig.scale,
    }),
  });

/** An outfit, on its body: every garment, its shoes, and the skin it leaves bare. */
export function outfitShapes(avatar: Avatar, body: Body): AvatarShape[] {
  const cut = tailor(body);
  const { s } = cut;
  const primary = (finish: AvatarFinish = "fabric"): Cloth => ({
    tint: "primary",
    finish,
  });
  const secondary = (finish: AvatarFinish = "fabric"): Cloth => ({
    tint: "secondary",
    finish,
  });
  const white: Cloth = { tint: paper, finish: "fabric" };
  const feet = (kind: Footwear) => shoes(body.rig, kind, "secondary");
  /** A white or coloured shirt under something else. */
  const underShirt = (cloth: Cloth, open = false): AvatarShape[] => [
    ...(open ? [yoke(body, 1.24)] : []),
    cut.top("shirt", cloth, {
      hem: 0.95 * s,
      lift: 0,
      crease: 0.001,
      across: 30,
      along: 16,
      neck: open ? cut.neckline(0.07, true) : cut.neckline(0.004),
    }),
  ];
  const worn = garments();
  return worn.some(({ name }) => name === "yoke")
    ? worn
    : [yoke(body, 1.33), ...worn];

  function garments(): AvatarShape[] {
    switch (avatar.outfit.style) {
      case "t-shirt": {
        const line = cut.neckline(0.022);
        return [
          yoke(body, 1.3),
          cut.top("t-shirt", primary(), {
            neck: line,
            lift: 0.004,
            crease: 0.007,
          }),
          cut.neckBand(secondary("knit"), line),
          ...cut.sleeves(primary(), { to: 1.165, lift: 0.006, flare: 0.007 }),
          ...bareArm(body, 1.2 * s),
          ...cut.trousers(secondary("denim"), { turnUp: true }),
          ...feet("trainers"),
        ];
      }
      case "polo": {
        const line = cut.neckline(0.075, true);
        return [
          yoke(body, 1.25),
          cut.top("polo shirt", primary("knit"), {
            neck: line,
            hem: 1.0 * s,
            lift: 0.004,
            crease: 0.005,
          }),
          cut.foldedCollar(secondary("knit"), { gap: 0.34, points: 0.046 }),
          cut.trim(
            "polo placket",
            primary(),
            [
              { y: 1.3, left: -0.015, right: 0.015 },
              { y: 1.205, left: -0.015, right: 0.015 },
            ],
            0.0065,
            { along: 7 },
          ),
          ...cut.buttons("paper", 1.285, 1.225, 2, {
            lift: 0.0095,
            size: 0.0045,
          }),
          ...cut.sleeves(primary("knit"), {
            to: 1.155,
            lift: 0.006,
            flare: 0.004,
            cuff: secondary("knit"),
          }),
          ...bareArm(body, 1.2 * s),
          ...cut.trousers(secondary(), { belt: dark }),
          ...feet("trainers"),
        ];
      }
      case "shirt": {
        const on = cut.worn(0.0045, 1);
        return [
          yoke(body, 1.27),
          cut.top("shirt", primary(), {
            neck: cut.neckline(0.045, true),
            hem: 1.0 * s,
            crease: 0.006,
          }),
          cut.foldedCollar(primary(), { gap: 0.26, points: 0.056 }),
          ...cut.placket(primary(), 1.02, "paper", on),
          cut.pocket(
            "chest pocket",
            primary(),
            [0.072, 1.225],
            [0.062, 0.066],
            0.006,
          ),
          ...cut.sleeves(primary(), { cuff: primary() }),
          ...cut.trousers(secondary(), { belt: dark }),
          ...feet("brogues"),
        ];
      }
      case "blazer": {
        const gap = cut.opening(
          [0.8, 0.95, 1.08, 1.2, 1.3, 1.39],
          [0.05, 0.014, 0.004, 0.032, 0.054, 0.05],
        );
        const coat = cut.jacket("blazer", primary(), {
          hem: 0.815,
          lift: 0.0125,
          gap,
          flare: 0.026,
        });
        return [
          ...underShirt(white, true),
          cut.foldedCollar(white, { gap: 0.34, points: 0.05, on: -0.001 }),
          coat.shape,
          ...cut.lapels(primary(), coat.on, gap, {
            to: 1.09,
            wide: 0.05,
            lift: 0.0125,
          }),
          ...cut.buttons(dark, 1.07, 1.0, 2, {
            x: 0.012,
            lift: 0.0195,
            size: 0.0075,
          }),
          ...bothSides((sign, side) =>
            cut.pocket(
              `${side} pocket flap`,
              primary(),
              [sign * 0.093, 0.945],
              [0.082, 0.03],
              0.0175,
              coat.on,
            ),
          ),
          cut.pocket(
            "breast pocket",
            secondary(),
            [0.083, 1.232],
            [0.05, 0.015],
            0.0165,
            coat.on,
          ),
          ...cut.sleeves(primary(), { lift: 0.0085, to: 0.825 }),
          ...cut.sleeves(white, {
            lift: 0.003,
            from: 0.88,
            to: 0.806,
            crease: 0,
          }),
          ...cut.trousers(secondary(), { tucked: true }),
          ...feet("brogues"),
        ];
      }
      case "suit": {
        const gap = cut.opening(
          [0.8, 0.95, 1.07, 1.2, 1.3, 1.39],
          [0.044, 0.012, 0.004, 0.034, 0.056, 0.05],
        );
        const coat = cut.jacket("suit jacket", primary(), {
          hem: 0.805,
          lift: 0.0125,
          gap,
          flare: 0.026,
          crease: 0.003,
        });
        const shirtOn = cut.worn(0.001, 1);
        return [
          ...underShirt(white),
          ...cut.tie("secondary", shirtOn),
          cut.foldedCollar(white, { gap: 0.23, points: 0.046, on: -0.001 }),
          coat.shape,
          ...cut.lapels(primary(), coat.on, gap, {
            to: 1.08,
            wide: 0.053,
            lift: 0.0125,
          }),
          ...cut.buttons(dark, 1.06, 0.99, 2, {
            x: 0.012,
            lift: 0.0195,
            size: 0.0075,
          }),
          ...bothSides((sign, side) =>
            cut.pocket(
              `${side} pocket flap`,
              primary(),
              [sign * 0.093, 0.94],
              [0.082, 0.028],
              0.0175,
              coat.on,
            ),
          ),
          cut.pocket(
            "pocket square",
            white,
            [0.083, 1.238],
            [0.044, 0.02],
            0.0165,
            coat.on,
          ),
          ...cut.sleeves(primary(), {
            lift: 0.0085,
            to: 0.825,
            crease: 0.0055,
          }),
          ...cut.sleeves(white, {
            lift: 0.003,
            from: 0.88,
            to: 0.806,
            crease: 0,
          }),
          ...cut.trousers(primary(), { tucked: true, loose: 0.007 }),
          ...feet("brogues"),
        ];
      }
      case "waistcoat": {
        const gap = cut.opening(
          [0.9, 0.98, 1.05, 1.18, 1.3, 1.39],
          [0.022, 0.002, 0.001, 0.026, 0.05, 0.062],
        );
        const vest = cut.jacket("waistcoat", primary(), {
          hem: 0.93,
          lift: 0.0135,
          gap,
          crease: 0.002,
          flare: 0,
        });
        return [
          ...underShirt(white),
          ...cut.tie("secondary", cut.worn(0.001, 1)),
          cut.foldedCollar(white, { gap: 0.23, points: 0.046 }),
          vest.shape,
          ...cut.lapels(primary(), vest.on, gap, {
            to: 1.13,
            wide: 0.026,
            lift: 0.009,
            notch: 1.27,
          }),
          ...cut.buttons("paper", 1.12, 0.985, 4, {
            lift: 0.0135,
            size: 0.0055,
          }),
          ...bothSides((sign, side) =>
            cut.pocket(
              `${side} waistcoat pocket`,
              primary(),
              [sign * 0.08, 1.05],
              [0.056, 0.015],
              0.0135,
              vest.on,
            ),
          ),
          // Shirt sleeves, rolled to the elbow.
          ...cut.sleeves(white, {
            to: 1.0,
            lift: 0.006,
            crease: 0.008,
            cuff: white,
          }),
          ...bareArm(body, 1.05 * s),
          ...cut.trousers(secondary(), { tucked: true, loose: 0.007 }),
          ...feet("brogues"),
        ];
      }
      case "hoodie":
        return [
          cut.top("hoodie", primary(), {
            hem: 0.915 * s,
            lift: 0.0105,
            crease: 0.0075,
            neck: cut.neckline(0.004),
          }),
          cut.band("hoodie hem", primary("knit"), 0.905 * s, 0.05 * s, 0.013),
          ...hood(cut),
          cut.trim(
            "pocket",
            primary(),
            [
              { y: 1.085, left: -0.062, right: 0.062 },
              { y: 1.035, left: -0.098, right: 0.098 },
              { y: 0.955, left: -0.102, right: 0.102 },
            ],
            0.0185,
            { across: 14, along: 9, on: cut.worn(0.0075, 1) },
          ),
          ...cut.sleeves(primary(), {
            lift: 0.0105,
            crease: 0.0095,
            cuff: primary("knit"),
          }),
          ...cut.trousers(secondary("denim"), { turnUp: true }),
          ...feet("trainers"),
        ];
      case "sweater": {
        const line = cut.neckline(0.012);
        return [
          cut.top("sweater", primary("knit"), {
            hem: 0.915 * s,
            lift: 0.009,
            crease: 0.0065,
            neck: line,
          }),
          cut.band(
            "sweater hem",
            secondary("knit"),
            0.907 * s,
            0.045 * s,
            0.0115,
          ),
          cut.neckBand(secondary("knit"), line, 0.0105),
          ...cut.sleeves(primary("knit"), {
            lift: 0.009,
            crease: 0.0085,
            cuff: secondary("knit"),
          }),
          ...cut.trousers(secondary()),
          ...feet("brogues"),
        ];
      }
      case "turtleneck":
        return [
          yoke(body, 1.33, primary("knit")),
          cut.top("turtleneck", primary("knit"), {
            hem: 1.0 * s,
            lift: 0.0045,
            crease: 0.0045,
            neck: cut.neckline(0),
          }),
          cut.standCollar(primary("knit"), {
            high: 0.056,
            roll: true,
            out: 0.004,
          }),
          ...cut.sleeves(primary("knit"), {
            lift: 0.0045,
            crease: 0.0055,
            cuff: primary("knit"),
          }),
          ...cut.trousers(secondary(), { belt: dark }),
          ...feet("boots"),
        ];
      case "cardigan": {
        const gap = cut.opening(
          [0.85, 0.95, 1.08, 1.2, 1.3, 1.39],
          [0.03, 0.022, 0.02, 0.034, 0.05, 0.052],
        );
        const knit = cut.jacket("cardigan", primary("knit"), {
          hem: 0.835,
          lift: 0.0125,
          gap,
          crease: 0.006,
          flare: 0.024,
        });
        return [
          yoke(body, 1.3),
          cut.top("inner top", white, {
            neck: cut.neckline(0.022),
            hem: 0.93 * s,
            lift: 0.001,
            crease: 0.003,
          }),
          cut.neckBand(white, cut.neckline(0.022), 0.005),
          knit.shape,
          // A ribbed band up both fronts and round the neck.
          ...bothSides((sign, side) => {
            const row = (y: number): PanelRow => {
              const edge = gap(y * s) / s - 0.002;
              return {
                y,
                left: sign === 1 ? edge : -edge - 0.021,
                right: sign === 1 ? edge + 0.021 : -edge,
              };
            };
            return cut.trim(
              `${side} cardigan band`,
              secondary("knit"),
              [1.36, 1.3, 1.2, 1.08, 0.96, 0.84].map(row),
              0.0185,
              {
                on: knit.on,
                along: 24,
                across: 5,
              },
            );
          }),
          ...cut.buttons("desk-top", 1.17, 0.9, 5, {
            x: 0.031,
            lift: 0.0215,
            size: 0.0075,
          }),
          ...bothSides((sign, side) =>
            cut.pocket(
              `${side} cardigan pocket`,
              primary("knit"),
              [sign * 0.095, 0.93],
              [0.068, 0.072],
              0.0175,
              knit.on,
            ),
          ),
          ...cut.sleeves(primary("knit"), {
            lift: 0.0105,
            crease: 0.0095,
            cuff: secondary("knit"),
          }),
          ...cut.trousers(secondary()),
          ...feet("brogues"),
        ];
      }
      case "varsity-jacket": {
        const gap = cut.opening(
          [0.9, 1.0, 1.15, 1.3, 1.39],
          [0.004, 0.004, 0.006, 0.03, 0.036],
        );
        const coat = cut.jacket("varsity jacket", primary(), {
          hem: 0.93,
          lift: 0.0145,
          gap,
          crease: 0.0065,
          flare: 0.006,
        });
        const cream: Cloth = { tint: { swatch: "#e8e4da" }, finish: "leather" };
        return [
          yoke(body, 1.3),
          cut.top("inner top", white, {
            neck: cut.neckline(0.022),
            hem: 0.95 * s,
            lift: 0,
            crease: 0.002,
          }),
          coat.shape,
          cut.standCollar(secondary("knit"), {
            high: 0.022,
            gap: 0.42,
            out: 0.009,
          }),
          cut.band(
            "jacket hem",
            secondary("knit"),
            0.922 * s,
            0.052 * s,
            0.0175,
          ),
          cut.band("jacket hem stripe", white, 0.922 * s, 0.011 * s, 0.0195),
          ...cut.buttons("paper", 1.2, 0.98, 5, {
            x: 0.012,
            lift: 0.0185,
            size: 0.007,
          }),
          ...chevrons(cut, coat.on),
          ...bothSides((sign, side) =>
            cut.trim(
              `${side} welt pocket`,
              cream,
              [
                {
                  y: 1.055,
                  left: sign * 0.09 - 0.008,
                  right: sign * 0.09 + 0.008,
                },
                {
                  y: 0.985,
                  left: sign * 0.105 - 0.008,
                  right: sign * 0.105 + 0.008,
                },
              ],
              0.023,
              { on: coat.on, across: 4, along: 6 },
            ),
          ),
          ...cut.sleeves(cream, {
            lift: 0.0125,
            crease: 0.0095,
            cuff: secondary("knit"),
          }),
          ...cut.trousers(secondary("denim"), { turnUp: true }),
          ...feet("trainers"),
        ];
      }
      case "biker-jacket": {
        const hide = primary("leather");
        const gap = cut.opening(
          [0.92, 1.0, 1.1, 1.22, 1.3, 1.39],
          [0.012, 0.012, 0.014, 0.034, 0.05, 0.05],
        );
        const coat = cut.jacket("biker jacket", hide, {
          hem: 0.945,
          lift: 0.0115,
          gap,
          crease: 0.007,
          flare: 0.002,
        });
        return [
          yoke(body, 1.3),
          cut.top("inner top", white, {
            neck: cut.neckline(0.022),
            hem: 0.965 * s,
            lift: 0.001,
            crease: 0.003,
          }),
          coat.shape,
          ...cut.lapels(hide, coat.on, gap, {
            to: 1.12,
            wide: 0.066,
            lift: 0.0115,
            notch: 1.262,
          }),
          ...cut.zip(coat.on, 1.13, 0.955, 0.0185, 0.022),
          ...bothSides((sign, side) =>
            cut.trim(
              `${side} zip pocket`,
              { tint: "metal-light", finish: "metal" },
              [
                {
                  y: 1.08,
                  left: sign * 0.078 - 0.003,
                  right: sign * 0.078 + 0.003,
                },
                {
                  y: 1.01,
                  left: sign * 0.105 - 0.003,
                  right: sign * 0.105 + 0.003,
                },
              ],
              0.0155,
              { on: coat.on, across: 3, along: 7, until: 1 },
            ),
          ),
          ...cut.buttons("metal-light", 1.248, 1.248, 1, {
            x: 0.094,
            lift: 0.0205,
            size: 0.0045,
            finish: "metal",
          }),
          ...cut.buttons("metal-light", 1.248, 1.248, 1, {
            x: -0.094,
            lift: 0.0205,
            size: 0.0045,
            finish: "metal",
          }),
          cut.band("jacket belt", hide, 0.955 * s, 0.03 * s, 0.016),
          cut.trim(
            "jacket buckle",
            { tint: "metal-light", finish: "metal" },
            [
              { y: 0.972, left: -0.016, right: 0.016 },
              { y: 0.938, left: -0.016, right: 0.016 },
            ],
            0.0205,
            { on: body.torso, along: 4, until: 1 },
          ),
          ...cut.sleeves(hide, { lift: 0.0085, crease: 0.0095, cuff: hide }),
          ...cut.trousers(secondary("denim"), { loose: 0.004 }),
          ...feet("boots"),
        ];
      }
      case "tracksuit":
        return [
          yoke(body, 1.33, primary()),
          cut.top("tracksuit top", primary(), {
            hem: 0.915 * s,
            lift: 0.009,
            crease: 0.0075,
            neck: cut.neckline(0.01),
          }),
          cut.standCollar(primary(), { high: 0.04, gap: 0.16, out: 0.006 }),
          ...cut.zip(cut.worn(0.0075, 1), 1.368, 0.925, 0.0125),
          cut.band(
            "tracksuit hem",
            secondary("knit"),
            0.905 * s,
            0.036 * s,
            0.0115,
          ),
          ...bothSides((sign, side) =>
            cut.trim(
              `${side} chest stripe`,
              secondary(),
              [
                {
                  y: 1.268,
                  left: sign === 1 ? 0.012 : -0.15,
                  right: sign === 1 ? 0.15 : -0.012,
                },
                {
                  y: 1.246,
                  left: sign === 1 ? 0.012 : -0.15,
                  right: sign === 1 ? 0.15 : -0.012,
                },
              ],
              0.0115,
              { on: cut.worn(0.0075, 1), across: 12, along: 4 },
            ),
          ),
          ...cut.sleeves(primary(), {
            lift: 0.009,
            crease: 0.009,
            cuff: secondary("knit"),
            stripe: "secondary",
          }),
          ...cut.trousers(primary(), {
            loose: 0.012,
            stripe: "secondary",
            gathered: true,
          }),
          ...feet("trainers"),
        ];
      case "lab-coat": {
        const gap = cut.opening(
          [0.5, 0.8, 1.0, 1.1, 1.22, 1.3, 1.39],
          [0.05, 0.028, 0.008, 0.008, 0.038, 0.054, 0.05],
        );
        const coat = cut.jacket("lab coat", white, {
          hem: 0.55,
          lift: 0.0145,
          gap,
          crease: 0.0055,
          flare: 0.034,
        });
        return [
          yoke(body, 1.27),
          cut.top("shirt", primary(), {
            neck: cut.neckline(0.045, true),
            hem: 1.0 * s,
            lift: 0,
            crease: 0.001,
          }),
          cut.foldedCollar(primary(), { gap: 0.28, points: 0.05, on: -0.001 }),
          coat.shape,
          ...cut.lapels(white, coat.on, gap, {
            to: 1.12,
            wide: 0.05,
            lift: 0.0145,
          }),
          ...cut.buttons("ceramic", 1.09, 0.9, 3, {
            x: 0.018,
            lift: 0.0195,
            size: 0.0075,
          }),
          cut.pocket(
            "coat breast pocket",
            white,
            [0.09, 1.215],
            [0.064, 0.07],
            0.0195,
            coat.on,
          ),
          ...(
            [
              [0.078, "ink"],
              [0.094, "primary"],
            ] as const
          ).map(([x, tint], index) =>
            surface({
              name: `pocket pen ${String(index + 1)}`,
              bone: "chest",
              tint,
              finish: "plastic",
              across: 6,
              along: 6,
              until: 1,
              weights: clothWeights(body.rig),
              point: sweep(
                [1.268, 1.21].map((y) =>
                  coat.on.facing(x * s, y * s, 0.019 * s),
                ),
                [0.0038 * s],
              ),
            }),
          ),
          ...bothSides((sign, side) =>
            cut.pocket(
              `${side} coat pocket`,
              white,
              [sign * 0.1, 0.87],
              [0.088, 0.1],
              0.0195,
              coat.on,
            ),
          ),
          ...cut.sleeves(white, { lift: 0.0105, crease: 0.008 }),
          ...cut.trousers(secondary(), { tucked: true }),
          ...feet("brogues"),
        ];
      }
      case "dress": {
        const line = cut.neckline(0.075);
        return [
          yoke(body, 1.24),
          cut.top("bodice", primary(), {
            neck: line,
            hem: 1.0 * s,
            lift: 0.003,
            crease: 0.0025,
          }),
          cut.skirt(primary(), {
            hem: 0.53,
            wide: 0.245,
            folds: 11,
            deep: 0.05,
          }),
          cut.band("belt", secondary("leather"), 1.035 * s, 0.03 * s, 0.0135),
          ...cut.sleeves(primary(), {
            to: 1.22,
            lift: 0.006,
            flare: 0.006,
            crease: 0.003,
          }),
          ...bareArm(body, 1.25 * s),
          ...bareLegs(body, 0.64 * s),
          ...feet("flats"),
        ];
      }
      case "blouse-and-skirt":
        return [
          yoke(body, 1.25),
          cut.top("blouse", primary(), {
            neck: cut.neckline(0.06, true),
            hem: 1.0 * s,
            lift: 0.0035,
            crease: 0.003,
          }),
          cut.foldedCollar(primary(), { gap: 0.3, points: 0.042 }),
          ...bow(cut),
          ...cut.buttons("paper", 1.2, 1.09, 3, { lift: 0.0075, size: 0.0042 }),
          ...cut.sleeves(primary(), {
            lift: 0.011,
            crease: 0.01,
            cuff: primary(),
          }),
          cut.skirt(secondary(), {
            hem: 0.5,
            wide: 0.182,
            folds: 6,
            deep: 0.022,
          }),
          cut.band("waistband", secondary(), 1.035 * s, 0.034 * s, 0.0125),
          ...bareLegs(body, 0.64 * s),
          ...feet("flats"),
        ];
      case "overalls": {
        const line = cut.neckline(0.022);
        const cloth = primary("denim");
        return [
          yoke(body, 1.3),
          cut.top("t-shirt", secondary(), {
            neck: line,
            hem: 1.0 * s,
            crease: 0.004,
          }),
          cut.neckBand(secondary("knit"), line),
          ...cut.sleeves(secondary(), { to: 1.165, lift: 0.006, flare: 0.007 }),
          ...bareArm(body, 1.2 * s),
          cut.top("overalls waist", cloth, {
            neck: (angle) =>
              (1.05 +
                0.035 * smoothstep(0.3, 1, Math.cos(angle)) +
                0.05 * smoothstep(-0.4, -1, Math.cos(angle))) *
              s,
            hem: 0.88 * s,
            lift: 0.009,
            along: 12,
          }),
          cut.trim(
            "bib",
            cloth,
            [
              { y: 1.258, left: -0.082, right: 0.082 },
              { y: 1.12, left: -0.092, right: 0.092 },
              { y: 1.05, left: -0.12, right: 0.12 },
            ],
            0.0105,
            { across: 14, along: 12 },
          ),
          cut.pocket("bib pocket", cloth, [0, 1.185], [0.092, 0.076], 0.0155),
          ...bothSides((sign, side) =>
            surface({
              name: `${side} strap`,
              bone: "chest",
              ...cloth,
              across: 7,
              along: 26,
              weights: clothWeights(body.rig),
              point: sweep(
                [
                  body.torso.facing(sign * 0.066 * s, 1.235 * s, 0.013 * s),
                  body.torso.facing(sign * 0.074 * s, 1.31 * s, 0.011 * s),
                  body.torso.facing(sign * 0.08 * s, 1.356 * s, 0.0125 * s),
                  [sign * 0.081 * s, 1.382 * s, -0.012 * s],
                  body.torso.facing(
                    sign * 0.078 * s,
                    1.352 * s,
                    0.0125 * s,
                    true,
                  ),
                  body.torso.facing(sign * 0.06 * s, 1.24 * s, 0.011 * s, true),
                  body.torso.facing(
                    sign * 0.025 * s,
                    1.09 * s,
                    0.011 * s,
                    true,
                  ),
                ],
                [0.0145 * s],
                { facing: [0, 0.75, 0.66], flat: 0.28 },
              ),
            }),
          ),
          ...bothSides((sign) =>
            cut.buttons("metal-light", 1.238, 1.238, 1, {
              x: sign * 0.066,
              lift: 0.019,
              size: 0.009,
              finish: "metal",
            }),
          ).flat(),
          ...cut.trousers(cloth, { loose: 0.012, turnUp: true }),
          ...feet("boots"),
        ];
      }
    }
  }
}

type Tailor = ReturnType<typeof tailor>;

/** A hood lying down the back, open round the neck, and its drawstrings. */
function hood(cut: Tailor): AvatarShape[] {
  const { s, collarAt, body } = cut;
  const weights = clothWeights(body.rig);
  return [
    surface({
      name: "hood",
      bone: "chest",
      tint: "primary",
      finish: "fabric",
      across: 12,
      along: 30,
      weights,
      point: (u, v) => {
        const angle = angleAt(v);
        const behind = smoothstep(0.35, -1, Math.cos(angle));
        const around = angleAt(u);
        // A fat roll, thin at the throat and heavy behind, sagging.
        const thick = mix(0.0165, 0.043, behind);
        const out = mix(0.016, 0.036, behind) + Math.sin(around) * thick;
        const up =
          mix(-0.004, 0.006, behind) +
          Math.cos(around) * mix(0.017, 0.043, behind);
        const sag = Math.max(Math.sin(around), 0) * behind * 0.035;
        const fold = Math.sin(angle * 6 + around * 2) * 0.0022 * behind;
        return collarAt(angle, out + fold, up - sag);
      },
      shade: (_point, u) =>
        mix(0.72, 1, smoothstep(-0.7, 0.5, Math.sin(angleAt(u)))),
    }),
    ...bothSides((sign, side) => [
      surface({
        name: `${side} drawstring`,
        bone: "chest",
        tint: "secondary",
        finish: "fabric",
        across: 5,
        along: 12,
        until: 1,
        weights,
        point: sweep(
          [
            collarAt(sign * 0.32, 0.028, -0.008),
            body.torso.facing(sign * 0.026 * s, 1.3 * s, 0.022 * s),
            body.torso.facing(sign * 0.03 * s, 1.215 * s, 0.0165 * s),
          ],
          [0.0032 * s],
        ),
      }),
      surface({
        name: `${side} drawstring end`,
        bone: "chest",
        tint: "metal-light",
        finish: "metal",
        across: 6,
        along: 4,
        until: 0,
        weights,
        point: sweep(
          [
            body.torso.facing(sign * 0.03 * s, 1.215 * s, 0.0165 * s),
            body.torso.facing(sign * 0.0305 * s, 1.198 * s, 0.0165 * s),
          ],
          [0.0042 * s],
        ),
      }),
    ]).flat(),
  ];
}

/** Two chevrons on the chest: a team's badge, with no letters in it. */
function chevrons(cut: Tailor, on: Stack): AvatarShape[] {
  const { s, body } = cut;
  return [0, 1].map((index) =>
    surface({
      name: `chevron ${String(index + 1)}`,
      bone: "chest",
      tint: "secondary",
      finish: "fabric",
      across: 5,
      along: 12,
      weights: clothWeights(body.rig),
      point: sweep(
        (
          [
            [0.06, 1.255],
            [0.083, 1.225],
            [0.106, 1.255],
          ] as const
        ).map(([x, y]) =>
          on.facing(x * s, (y - index * 0.024) * s, 0.0165 * s),
        ),
        [0.0065 * s],
        { flat: 0.4 },
      ),
    }),
  );
}

/** A soft bow at the throat of a blouse. */
function bow(cut: Tailor): AvatarShape[] {
  const { s, body } = cut;
  const weights = clothWeights(body.rig);
  const at = (x: number, y: number, lift: number): Vec3 =>
    body.torso.facing(x * s, y * s, lift * s);
  const ribbon = (
    name: string,
    points: readonly Vec3[],
    widths: readonly number[],
  ) =>
    surface({
      name,
      bone: "chest",
      tint: "secondary",
      finish: "fabric",
      across: 8,
      along: 10,
      weights,
      point: sweep(
        points,
        widths.map((width) => width * s),
        { flat: 0.4 },
      ),
      shade: (_point, u) => mix(0.8, 1.02, Math.abs(Math.sin(u * 8))),
    });
  return [
    ...bothSides((sign, side) => [
      ribbon(
        `${side} bow loop`,
        [
          at(sign * 0.004, 1.318, 0.024),
          at(sign * 0.028, 1.326, 0.029),
          at(sign * 0.05, 1.314, 0.02),
        ],
        [0.006, 0.0165, 0.012],
      ),
      ribbon(
        `${side} bow end`,
        [
          at(sign * 0.004, 1.314, 0.022),
          at(sign * 0.014, 1.27, 0.016),
          at(sign * 0.021, 1.205, 0.0135),
        ],
        [0.006, 0.0105, 0.0125],
      ),
    ]).flat(),
    ribbon(
      "bow knot",
      [at(0, 1.332, 0.024), at(0, 1.306, 0.026)],
      [0.009, 0.009],
    ),
  ];
}
