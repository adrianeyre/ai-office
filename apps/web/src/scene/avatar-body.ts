import type { Avatar } from "@ai-office/shared/avatar";

import type { BoneName, Rig } from "./avatar-rig.ts";
import {
  bothSides,
  limbBones,
  surface,
  type AvatarFinish,
  type AvatarShape,
  type BoneWeights,
  type Tint,
} from "./avatar-shapes.ts";
import {
  bell,
  clamp,
  mix,
  noise,
  smoothstep,
  stackOf,
  sweep,
  wrap,
  type Section,
  type Stack,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";

// An Avatar's body under and in its clothes: a torso, arms, legs and feet
// built from cross-sections on the rig's joints, whose vertices are shared
// between the bones either side of a joint so elbows, knees and the waist
// bend smoothly, and hands with fingers. The clothes themselves are cut
// from these in avatar-outfits.ts.

type Side = "left" | "right";
type Sign = 1 | -1;

/** The body's surfaces, for clothes to be cut from. */
export interface Body {
  readonly rig: Rig;
  readonly torso: Stack;
  /** How far the chest's shape stands out from its cross-sections. */
  readonly relief: (x: number, y: number, angle: number) => number;
  /** A section round the hips and both legs, for a coat or a skirt to clear. */
  readonly around: (y: number) => Section;
  readonly arm: (side: Side, sign: Sign) => Stack;
  readonly leg: (side: Side, sign: Sign) => Stack;
  /** The heights clothes are cut at, in metres. */
  readonly heights: {
    readonly neck: number;
    readonly waist: number;
    readonly hem: number;
    readonly crotch: number;
  };
}

export function bodyOf(avatar: Avatar, rig: Rig): Body {
  const { scale: s, build, limbRadii, joints } = rig;
  const feminine = avatar.presentation === "female";
  const masculine = avatar.presentation === "male";
  const between = Math.sqrt(build.hips * build.shoulders);
  const waist = between * (feminine ? 0.9 : masculine ? 1.02 : 0.97);
  const at = (
    y: number,
    width: number,
    front: number,
    back: number,
    z = 0,
    square = 2.3,
  ): Section => ({
    y: y * s,
    width: width * s,
    front: front * s * build.depth,
    back: back * s * build.depth,
    z: z * s,
    square,
  });
  const chest = build.shoulders;
  const bust = feminine ? 0.02 : 0;
  const relief: Body["relief"] = (x, y, angle) => {
    const ahead = Math.max(Math.cos(angle), 0);
    const up = y / s;
    const side = Math.abs(x) / s;
    const push =
      bust * bell(up - 1.225, 0.062) * bell(side - 0.068 * chest, 0.066) +
      // The chest's plates, and the hollow between them.
      (masculine ? 0.006 : 0.002) *
        bell(up - 1.25, 0.05) *
        bell(side - 0.075, 0.055);
    return push * ahead * s * build.depth;
  };
  const torso = stackOf(
    [
      at(0.775, 0.06 * build.hips, 0.035, 0.07, 0, 2),
      at(0.82, 0.13 * build.hips, 0.07, 0.108),
      at(0.88, 0.16 * build.hips, 0.099, 0.123),
      at(0.95, 0.154 * build.hips, 0.103, 0.111),
      at(1.04, 0.137 * waist, 0.101, 0.094),
      at(1.12, 0.143 * mix(waist, chest, 0.5), 0.107, 0.1),
      at(1.21, 0.162 * chest, 0.112, 0.112),
      at(1.275, 0.18 * chest, 0.103, 0.113, -0.004),
      at(1.318, 0.183 * chest, 0.088, 0.102, -0.008, 2.15),
      at(1.344, 0.164 * chest, 0.075, 0.09, -0.009, 2.05),
      at(1.366, 0.116 * chest, 0.066, 0.081, -0.008, 2),
      at(1.386, 0.076 * mix(chest, 1, 0.6), 0.058, 0.07, -0.006, 2),
      at(1.41, 0.056, 0.05, 0.056, -0.004, 2),
    ],
    ([x, y, z], angle) => [x, y, z + relief(x, y, angle)],
  );
  const upper = limbRadii.upperArm / 0.048;
  const lower = limbRadii.forearm / 0.04;
  const thick = limbRadii.thigh / 0.07;
  const calf = limbRadii.shin / 0.052;
  const limb =
    (centre: Vec3) =>
    (
      y: number,
      width: number,
      front: number,
      back: number,
      scale: number,
      x = 0,
      z = 0,
    ): Section => ({
      y: y * s,
      width: width * scale,
      front: front * scale,
      back: back * scale,
      x: centre[0] + x * s,
      z: centre[2] + z * s,
    });
  const body: Body = {
    rig,
    torso,
    relief,
    heights: {
      neck: 1.388 * s,
      waist: 1.03 * s,
      hem: 0.885 * s,
      crotch: 0.78 * s,
    },
    arm(side, sign) {
      const cut = limb(joints[limbBones[side].UpperArm]);
      const [u, l, cap] = [upper * s, lower * s, mix(1, upper, 0.55) * s];
      return stackOf([
        // The shoulder's cap leans in to the neck, under the torso's edge,
        // so the line from the neck runs on down the arm.
        cut(1.347, 0.034, 0.036, 0.038, cap, -sign * 0.047),
        cut(1.328, 0.045, 0.046, 0.048, cap, -sign * 0.027),
        cut(1.3, 0.05, 0.052, 0.054, cap, -sign * 0.0125),
        cut(1.27, 0.0495, 0.052, 0.054, u, -sign * 0.002),
        cut(1.2, 0.045, 0.048, 0.049, u),
        cut(1.12, 0.042, 0.044, 0.045, u),
        cut(1.05, 0.038, 0.039, 0.041, u),
        cut(0.99, 0.0385, 0.042, 0.04, l),
        cut(0.9, 0.032, 0.036, 0.034, l),
        cut(0.83, 0.0245, 0.0285, 0.027, l),
        cut(0.79, 0.0205, 0.0265, 0.025, l),
      ]);
    },
    leg(side, sign) {
      const cut = limb(joints[limbBones[side].Thigh]);
      const [t, c] = [thick * s, calf * s];
      // The top of the thigh takes less of a heavy build than the rest.
      const full = mix(1, thick, 0.6) * s;
      // As wide as the hips and as deep as the seat, whatever the thighs.
      const seat = (
        y: number,
        width: number,
        front: number,
        back: number,
        x = 0,
      ): Section => ({
        ...cut(
          y,
          width * build.hips,
          front * build.depth,
          back * build.depth,
          s,
          x,
        ),
      });
      return stackOf([
        // Its top fills the seat out from inside, so the two are one shape.
        seat(0.945, 0.05, 0.074, 0.08, -sign * 0.008),
        seat(0.9, 0.063, 0.082, 0.099, -sign * 0.002),
        seat(0.86, 0.071, 0.0865, 0.1),
        cut(0.79, 0.0765, 0.085, 0.082, full),
        cut(0.72, 0.0725, 0.076, 0.072, full),
        cut(0.6, 0.06, 0.062, 0.06, t),
        cut(0.5, 0.053, 0.056, 0.05, t),
        cut(0.44, 0.053, 0.054, 0.05, c),
        cut(0.35, 0.053, 0.046, 0.062, c),
        cut(0.24, 0.044, 0.04, 0.05, c),
        cut(0.14, 0.034, 0.034, 0.037, c),
        cut(0.075, 0.033, 0.034, 0.036, c),
      ]);
    },
    around(y) {
      const seat = torso.section(clamp(y, 0.88 * s, 1.41 * s));
      const leg = body.leg("left", 1).section(Math.min(y, 0.945 * s));
      const past = smoothstep(0.97 * s, 0.9 * s, y);
      return {
        ...seat,
        y,
        width: Math.max(seat.width, past * (leg.x + leg.width)),
        // Full enough to clear the thighs either side of the middle.
        front: Math.max(
          seat.front * mix(1, 1.12, past),
          past * (leg.z - seat.z + leg.front) * 1.14,
        ),
        back: Math.max(seat.back, past * (seat.z - leg.z + leg.back)),
      };
    },
  };
  return body;
}

/** Weights along a chain of bones, each from its height down to the next's. */
const along =
  (
    chain: readonly (readonly [bone: BoneName, from: number])[],
    spread: number,
  ) =>
  ([, y]: Vec3): BoneWeights => {
    // From the top bone down: each joint hands over to the bone below it.
    let left = 1;
    return chain.map(([bone], index) => {
      const next = chain[index + 1];
      const share =
        next === undefined
          ? left
          : left * smoothstep(next[1] - spread, next[1] + spread, y);
      left -= share;
      return [bone, share];
    });
  };

export const armWeights = (rig: Rig, side: Side) => {
  const bones = limbBones[side];
  return along(
    [
      [bones.UpperArm, Infinity],
      [bones.Forearm, rig.joints[bones.Forearm][1]],
      [bones.Hand, rig.joints[bones.Hand][1]],
    ],
    0.042 * rig.scale,
  );
};

export const legWeights = (rig: Rig, side: Side) => {
  const bones = limbBones[side];
  return along(
    [
      [bones.Thigh, Infinity],
      [bones.Shin, rig.joints[bones.Shin][1]],
    ],
    0.055 * rig.scale,
  );
};

/**
 * A garment's vertex on the body: the spine's bones above the hips; below
 * them on the thighs, more and more towards the knees, each side on its
 * own thigh and the middle on both, so it falls over the lap in a chair.
 */
export const clothWeights = (rig: Rig) => {
  const { joints, scale: s } = rig;
  const spine = along(
    [
      ["chest", Infinity],
      ["spine", joints.chest[1] - 0.03 * s],
      ["hips", joints.spine[1]],
    ],
    0.06 * s,
  );
  return (point: Vec3): BoneWeights => {
    const [x, y] = point;
    const [hipX, hipY] = joints.leftThigh;
    if (y >= hipY) {
      return spine(point);
    }
    // Mostly the thighs' within a hand of the hip, so a lap stays covered.
    const down = 1 - (1 - clamp((hipY - y) / (hipY - joints.leftShin[1]))) ** 3;
    const across = clamp(x / hipX, -1, 1);
    return [
      ["hips", 1 - down],
      ["leftThigh", down * (0.5 + across / 2)],
      ["rightThigh", down * (0.5 - across / 2)],
    ];
  };
};

/** Shade where the arms hang against the body, and where it tucks in. */
export const torsoShade =
  (rig: Rig) =>
  ([x, y, z]: Vec3): number => {
    const s = rig.scale;
    const side = Math.abs(x) / (0.16 * s * rig.build.shoulders);
    return (
      1 -
      0.24 *
        smoothstep(0.75, 1.02, side) *
        smoothstep(0.98, 1.2, y / s) *
        smoothstep(1.36, 1.28, y / s) -
      0.16 * smoothstep(0.02, -0.04, z / s) * bell(y / s - 1.04, 0.05)
    );
  };

/** Cloth that has been worn: soft creases, deepest at `joint`. */
export const creased = (
  stack: Stack,
  joint: number,
  depth: number,
  seed: number,
  scale: number,
): Stack => {
  const crease = (point: Vec3, angle: number, y: number): Vec3 => {
    const centre = stack.section(y);
    const near = 0.25 + bell(y - joint, 0.1 * scale);
    const fold =
      noise(
        Math.sin(angle) * 1.1 + seed,
        (y / scale) * 26 + Math.cos(angle) * 1.6,
        Math.cos(angle) * 1.1,
      ) *
      depth *
      near;
    const [dx, dz] = [point[0] - centre.x, point[2] - centre.z];
    const out = Math.hypot(dx, dz) || 1;
    return [
      point[0] + (dx / out) * fold,
      point[1],
      point[2] + (dz / out) * fold,
    ];
  };
  const point: Stack["point"] = (angle, y, lift) =>
    crease(stack.point(angle, y, lift), angle, y);
  return {
    ...stack,
    point,
    facing: (x, y, lift, back) =>
      crease(stack.facing(x, y, lift, back), back === true ? Math.PI : 0, y),
  };
};

/** A bare arm, from under its sleeve at `from` to the wrist. */
export const bareArm = (body: Body, from: number): AvatarShape[] =>
  bothSides((sign, side) =>
    surface({
      name: `${side} bare arm`,
      bone: limbBones[side].Forearm,
      tint: "skin",
      finish: "skin",
      across: 18,
      along: 14,
      weights: armWeights(body.rig, side),
      point: wrap(body.arm(side, sign), {
        to: from,
        from: 0.785 * body.rig.scale,
      }),
    }),
  );

/** Bare legs, from under a hem at `from` to the shoes. */
export const bareLegs = (body: Body, from: number): AvatarShape[] =>
  bothSides((sign, side) =>
    surface({
      name: `${side} bare leg`,
      bone: limbBones[side].Shin,
      tint: "skin",
      finish: "skin",
      across: 18,
      along: 16,
      weights: legWeights(body.rig, side),
      point: wrap(body.leg(side, sign), {
        to: from,
        from: 0.06 * body.rig.scale,
      }),
    }),
  );

/** The fingers, front to back: where they start, how long, how thick, all for an average hand. */
const fingers = [
  { z: 0.0275, length: 0.044, radius: 0.0082, drop: -0.053 },
  { z: 0.0095, length: 0.05, radius: 0.0086, drop: -0.056 },
  { z: -0.0085, length: 0.046, radius: 0.0082, drop: -0.054 },
  { z: -0.0255, length: 0.036, radius: 0.0072, drop: -0.049 },
] as const;

/** Both hands: a palm, four fingers a little curled, and a thumb. */
export function hands(rig: Rig): AvatarShape[] {
  const s = rig.scale;
  const k = s * Math.sqrt(rig.build.limbs);
  return bothSides((sign, side) => {
    const bone = limbBones[side].Hand;
    const wrist = rig.joints[bone];
    // The palm faces the body.
    const at = (inwards: number, y: number, z: number): Vec3 => [
      wrist[0] - sign * inwards * k,
      wrist[1] + y * k,
      wrist[2] + z * k,
    ];
    const palm = stackOf(
      (
        [
          [0.014, 0.0175, 0.0225, 2.1],
          [-0.008, 0.0165, 0.0275, 2.3],
          [-0.03, 0.0155, 0.036, 2.6],
          [-0.052, 0.0135, 0.037, 2.7],
          [-0.063, 0.009, 0.033, 2.6],
        ] as const
      ).map(([y, width, deep, square]) => ({
        y: wrist[1] + y * k,
        x: wrist[0],
        z: wrist[2] + 0.001 * k,
        width: width * k,
        front: deep * k,
        back: deep * k,
        square,
      })),
    );
    const skin = { bone, tint: "skin", finish: "skin" } as const;
    return [
      surface({
        ...skin,
        name: `${side} hand`,
        across: 12,
        along: 6,
        point: wrap(palm, { roundBottom: 0.008 * k }),
      }),
      ...fingers.map(({ z, length, radius, drop }, index) =>
        surface({
          ...skin,
          name: `${side} finger ${String(index + 1)}`,
          across: 6,
          along: 7,
          point: sweep(
            [
              at(0.001, drop + 0.014, z),
              at(0.0015, drop, z),
              at(0.006, drop - length * 0.45, z * 0.98),
              at(0.0155, drop - length * 0.86, z * 0.94),
            ],
            [radius, radius, radius * 0.94, radius * 0.78].map(
              (width) => width * k,
            ),
          ),
          shade: (_point, _u, v) => mix(0.86, 1, smoothstep(0.1, 0.45, v)),
        }),
      ),
      surface({
        ...skin,
        name: `${side} thumb`,
        across: 7,
        along: 7,
        point: sweep(
          [
            at(0.004, -0.008, 0.014),
            at(0.01, -0.026, 0.034),
            at(0.0145, -0.046, 0.043),
            at(0.018, -0.066, 0.0425),
          ],
          [0.0125, 0.0118, 0.0098, 0.0078].map((width) => width * k),
        ),
      }),
    ];
  }).flat();
}

/** What an Avatar wears on its feet. */
export type Footwear = "trainers" | "brogues" | "boots" | "flats";

/** The darkest outfit swatch, for shoes; soles and trainers are off-white. */
const dark: Tint = { swatch: "#2b2b2b" };
const pale: Tint = { swatch: "#e8e4da" };

/** Both shoes, standing on the floor: a sole, an upper, and laces or a stripe. */
export function shoes(rig: Rig, kind: Footwear, accent: Tint): AvatarShape[] {
  const s = rig.scale;
  const trainers = kind === "trainers";
  const upperTint = trainers ? pale : dark;
  const finish: AvatarFinish = trainers ? "fabric" : "leather";
  return bothSides((sign, side) => {
    const bone = limbBones[side].Foot;
    const [x, , z] = rig.joints[bone];
    const cut = (
      y: number,
      width: number,
      front: number,
      back: number,
      square = 2.3,
    ): Section => ({
      y: y * s,
      x,
      z,
      width: width * s,
      front: front * s,
      back: back * s,
      square,
    });
    // Narrower at the heel and the toe's outer side than across the ball.
    const foot = ([px, y, pz]: Vec3): Vec3 => {
      const ahead = (pz - z) / s;
      const narrow =
        1 -
        0.2 * smoothstep(0.02, -0.06, ahead) -
        0.14 * smoothstep(0.09, 0.15, ahead);
      return [
        x +
          (px - x) * narrow -
          sign * 0.006 * s * smoothstep(0.04, 0.15, ahead),
        y,
        pz,
      ];
    };
    const sole = trainers ? 0.026 : 0.014;
    const upper = stackOf(
      kind === "flats"
        ? [
            cut(0.008, 0.041, 0.143, 0.062),
            cut(0.024, 0.0405, 0.139, 0.063),
            cut(0.038, 0.037, 0.12, 0.06),
            cut(0.05, 0.034, 0.075, 0.056),
          ]
        : [
            cut(sole * 0.5, 0.0445, 0.15, 0.066),
            cut(0.036, 0.0445, 0.147, 0.066),
            cut(0.052, 0.0425, 0.132, 0.064),
            cut(0.068, 0.039, 0.096, 0.061),
            cut(0.084, 0.0365, 0.066, 0.058),
            cut(kind === "boots" ? 0.13 : 0.1, 0.0365, 0.046, 0.05),
          ],
      foot,
    );
    const outsole = stackOf(
      [
        cut(0, 0.0455, 0.15, 0.067, 2.4),
        cut(sole * 0.35, 0.048, 0.155, 0.071, 2.4),
        cut(sole, 0.047, 0.154, 0.07, 2.4),
      ],
      foot,
    );
    const laces = kind === "flats" ? 0 : kind === "boots" ? 5 : 4;
    return [
      surface({
        name: `${side} sole`,
        bone,
        tint: trainers ? "paper" : { swatch: "#1c1c1c" },
        finish: "plastic",
        across: 22,
        along: 4,
        point: wrap(outsole, { roundBottom: 0.004 * s, roundTop: 0.003 * s }),
      }),
      surface({
        name: `${side} shoe`,
        bone,
        tint: upperTint,
        finish,
        across: 22,
        along: 8,
        point: wrap(upper, { hem: 0.004 * s }),
        shade: (_point, _u, v) => mix(1, 0.8, smoothstep(0.75, 1, v)),
      }),
      // Inside the shoe, under the ankle.
      {
        name: `${side} insole`,
        kind: "ellipsoid" as const,
        bone,
        tint: kind === "flats" ? ("skin" as const) : dark,
        finish: "fabric" as const,
        detail: "small" as const,
        at: [x, (kind === "flats" ? 0.036 : 0.07) * s, z + 0.006 * s] as Vec3,
        radii: (kind === "flats"
          ? [0.032 * s, 0.02 * s, 0.085 * s]
          : [0.034 * s, 0.02 * s, 0.05 * s]) as Vec3,
      },
      ...Array.from({ length: laces }, (_, index) => {
        const y = (0.06 + index * (kind === "boots" ? 0.0125 : 0.0105)) * s;
        const reach = 0.017 * s;
        return surface({
          name: `${side} lace ${String(index + 1)}`,
          bone,
          tint: trainers ? accent : { swatch: "#4a3021" },
          finish: "fabric",
          across: 4,
          along: 4,
          until: 1,
          point: sweep(
            [-1, 0, 1].map((share) =>
              upper.facing(
                x + share * reach,
                y - Math.abs(share) * 0.004 * s,
                0.001 * s,
              ),
            ),
            [0.0025 * s],
            { flat: 0.7 },
          ),
        });
      }),
      ...(trainers
        ? bothSides((flank) =>
            surface({
              name: `${side} shoe stripe ${flank === 1 ? "left" : "right"}`,
              bone,
              tint: accent,
              finish: "fabric",
              across: 5,
              along: 6,
              until: 1,
              point: sweep(
                [
                  upper.point(flank * 1.0, 0.034 * s, 0.0005 * s),
                  upper.point(flank * 1.3, 0.05 * s, 0.0008 * s),
                  upper.point(flank * 1.75, 0.07 * s, 0.0008 * s),
                ],
                [0.0035 * s, 0.0065 * s, 0.004 * s],
                { facing: [flank, 0, 0], flat: 0.3 },
              ),
            }),
          )
        : []),
    ];
  }).flat();
}
