import type { Avatar } from "@ai-office/shared/avatar";

import type { Head } from "./avatar-head.ts";
import type { Rig } from "./avatar-rig.ts";
import {
  bothSides,
  surface,
  type AvatarShape,
  type BoneWeights,
  type Tint,
} from "./avatar-shapes.ts";
import {
  angleAt,
  bell,
  cells,
  clamp,
  curveThrough,
  mix,
  noise,
  smoothstep,
  sweep,
  type SurfacePoint,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";

// An Avatar's hair: a scalp of clumped strands grown from the crown to a
// hairline, thick and combed as its style has it, with the style's own
// tail, bun, braids or fringe; and its beard, cut from its own jaw.

const degrees = Math.PI / 180;

/**
 * The hairline: how far up the head hair starts (-1 the chin, 1 the crown),
 * by the angle round from the face: over the forehead, down the temple to
 * a sideburn, round the ear, and down to the nape.
 */
const hairline = curveThrough(
  [0, 26, 44, 58, 70, 80, 90, 102, 118, 145, 180],
  [0.61, 0.635, 0.6, 0.45, 0.13, -0.05, 0.13, 0.08, -0.26, -0.46, -0.52],
);

interface ScalpOptions {
  /** How thick the hair is, by angle (degrees, -180 to 180) and height (-1 to 1), on an average head. */
  readonly thick: (angle: number, up: number) => number;
  /** Clumps round the head, how deep the combing is, and how much it swirls. */
  readonly clumps?: number;
  readonly comb?: number;
  readonly swirl?: number;
  /** How far down it hangs instead of the hairline, by angle, if it does. */
  readonly hang?: (angle: number) => number;
  /** How wide it stands at a height below the ears, against the head. */
  readonly flare?: (up: number) => number;
  readonly across?: number;
  readonly along?: number;
  readonly weights?: (point: Vec3) => BoneWeights;
  /** Rounded curls of this size, in metres, instead of combed strands. */
  /** How uneven its ends are, and how sharply it thins to them (more: later). */
  readonly tips?: number;
  readonly taper?: number;
  readonly curls?: { readonly size: number; readonly depth: number };
}

function scalp(rig: Rig, head: Head, options: ScalpOptions): AvatarShape {
  const s = rig.scale;
  const { centre, radii, skull } = head;
  const {
    thick,
    clumps = 13,
    comb = 0.0035,
    swirl = 0.5,
    hang,
    flare = () => 1,
    across = 64,
    along = 20,
    weights,
    curls,
    tips = 0.045,
    taper = 5,
  } = options;
  /** Where between two clumps a strand is: 1 on a clump, 0 in the valley. */
  const clumpAt = (angle: number, v: number) => {
    const wander = noise(angle * 2.2, v * 1.7, 4) * 0.55;
    return (
      Math.abs(Math.sin((angle + swirl * v) * clumps * 0.5 + wander)) ** 0.55
    );
  };
  const curlAt = ([x, y, z]: Vec3) =>
    curls === undefined
      ? 0
      : 1 -
        cells(
          (x - centre[0]) / (curls.size * s),
          (y - centre[1]) / (curls.size * s),
          (z - centre[2]) / (curls.size * s),
        );
  const place = (angle: number, share: number, inside: number): Vec3 => {
    const turned = angle / degrees;
    const line = hairline(Math.abs(turned));
    const low = hang === undefined ? line : Math.min(hang(turned), line);
    const clump = clumpAt(angle, share);
    // Clumps end unevenly, in points.
    const tip = low - (curls === undefined ? tips : 0.01) * (clump - 0.5);
    // Evenly spaced over the crown, whose top is a pole.
    const edgeTurn = Math.acos(clamp(tip, -1, 1));
    // Hanging hair goes over the head as far as the ears, then straight down.
    const over =
      hang === undefined || tip >= 0 ? 1 : Math.PI / 2 / (Math.PI / 2 - tip);
    const up =
      over === 1
        ? Math.cos(share * edgeTurn)
        : share < over
          ? Math.cos((share / over) * (Math.PI / 2))
          : mix(0, tip, (share - over) / (1 - over));
    const free = hang !== undefined && up < 0;
    const [px, , pz] = skull.point(
      angle,
      centre[1] + (free ? 0 : up) * radii[1],
    );
    const point: Vec3 = [px, centre[1] + up * radii[1], pz];
    const out: Vec3 = [
      (px - centre[0]) / radii[0] ** 2,
      free ? 0 : (point[1] - centre[1]) / radii[1] ** 2,
      (pz - centre[2]) / radii[2] ** 2,
    ];
    const length = Math.hypot(...out) || 1;
    // Thin at the hairline, full above it.
    const thinned = (1 - share ** (hang === undefined ? taper : 2.5)) ** 0.6;
    const edge =
      hang === undefined
        ? thinned
        : mix(1, thinned, smoothstep(-0.2, 0.3, tip));
    const curl = curls === undefined ? 0 : curlAt(point) * curls.depth;
    const lift =
      (mix(0.0022, thick(turned, up), edge) +
        (curl +
          (curls === undefined ? clump - 0.6 : 0) *
            comb *
            Math.sin(Math.PI * clamp(share * 0.9 + 0.08))) *
          mix(0.35, 1, edge)) *
      (1 - inside);
    const wide = free ? flare(up) : 1;
    return [
      mix(centre[0], px, wide) +
        (out[0] / length) * lift * s -
        Math.sin(angle) * inside * 0.014 * s,
      point[1] + (out[1] / length) * lift * s,
      mix(centre[2], pz, wide) +
        (out[2] / length) * lift * s -
        Math.cos(angle) * inside * 0.014 * s,
    ];
  };
  // Hanging hair has an inside too, seen past the face from in front.
  const outer = hang === undefined ? 0.94 : 0.76;
  const point: SurfacePoint = (u, v) => {
    const angle = angleAt(u);
    return v <= outer
      ? place(angle, v / outer, 0)
      : hang === undefined
        ? place(angle, 1, (v - outer) / (1 - outer))
        : place(angle, mix(1, 0.6, (v - outer) / (1 - outer)), 1);
  };
  return surface({
    name: "hair",
    bone: "head",
    tint: "hair",
    finish: curls === undefined ? "hair" : "curls",
    across,
    along,
    point,
    ...(weights === undefined ? {} : { weights }),
    // Dark between the clumps and inside, light where they catch the sky.
    shade: (at, u, v) =>
      v > outer
        ? 0.55
        : curls === undefined
          ? mix(0.7, 1.08, clumpAt(angleAt(u), v / outer))
          : mix(0.62, 1.12, smoothstep(0.25, 0.85, curlAt(at))),
  });
}

/** A lock of hair along a path, tapering to its tip. */
const lock = (
  name: string,
  points: readonly Vec3[],
  widths: readonly number[],
  options: {
    readonly facing?: Vec3;
    readonly flat?: number;
    readonly weights?: (point: Vec3) => BoneWeights;
    readonly across?: number;
    readonly along?: number;
  } = {},
): AvatarShape =>
  surface({
    name,
    bone: "head",
    tint: "hair",
    finish: "hair",
    across: options.across ?? 8,
    along: options.along ?? 11,
    ...(options.weights === undefined ? {} : { weights: options.weights }),
    point: sweep(points, widths, {
      facing: options.facing ?? [0, 0, 1],
      flat: options.flat ?? 0.6,
    }),
    shade: (_point, _u, v) => mix(0.82, 1.06, Math.sin(Math.PI * clamp(v))),
  });

/** Hair below the neck rests on the shoulders, so it turns less than the head. */
const hangingWeights =
  (rig: Rig) =>
  ([, y]: Vec3): BoneWeights => {
    const s = rig.scale;
    const onHead = smoothstep(
      rig.joints.neck[1] - 0.09 * s,
      rig.joints.head[1] + 0.02 * s,
      y,
    );
    return [
      ["head", onHead],
      ["chest", 1 - onHead],
    ];
  };

/** The hair, in its style; `pressed` flat on top, under a cap or a hat. */
export function hairShapes(
  avatar: Avatar,
  rig: Rig,
  head: Head,
  pressed = avatar.accessories.includes("cap"),
): AvatarShape[] {
  const s = rig.scale;
  const { centre, radii, skull } = head;
  /** Under a cap nothing above its band is thicker than it allows. */
  const under =
    (thick: (angle: number, up: number) => number) =>
    (angle: number, up: number) =>
      pressed
        ? Math.min(
            thick(angle, up),
            mix(0.012, 0.005, smoothstep(0.1, 0.4, up)),
          )
        : thick(angle, up);
  /** A place behind or beside the head, off the skull. */
  const off = (angle: number, up: number, lift: number): Vec3 =>
    skull.point(angle * degrees, centre[1] + up * radii[1], lift * s);
  const from = (x: number, y: number, z: number): Vec3 => [
    centre[0] + x * s,
    centre[1] + y * s,
    centre[2] + z * s,
  ];
  switch (avatar.hairstyle) {
    case "bald":
      return [];
    case "crop":
      return [
        scalp(rig, head, {
          thick: under(
            (angle, up) =>
              0.0055 + 0.0045 * smoothstep(0.35, 0.8, up) * bell(angle, 95),
          ),
          clumps: 26,
          comb: 0.0016,
          tips: 0.012,
          taper: 2,
        }),
      ];
    case "short":
      return [
        // Swept up and across from a side parting.
        scalp(rig, head, {
          thick: under(
            (angle, up) =>
              0.009 +
              0.016 * smoothstep(0.2, 0.8, up) +
              0.017 * bell(angle + 12, 46) * bell(up - 0.74, 0.2) -
              0.013 * bell(angle - 38, 7) * smoothstep(0.45, 0.7, up),
          ),
          clumps: 15,
          comb: 0.0062,
          swirl: 1.1,
        }),
        ...(pressed
          ? []
          : [-34, -18, -2, 14].map((angle, index) =>
              lock(
                `fringe ${String(index + 1)}`,
                [
                  off(angle + 20, 0.86, 0.016),
                  off(angle + 11, 0.79, 0.03),
                  off(angle + 1, 0.71, 0.03),
                  off(angle - 11, 0.64, 0.016),
                ],
                [0.008, 0.0145, 0.0125, 0.003].map((width) => width * s),
                { facing: [0, 0.7, 0.7], flat: 0.62 },
              ),
            )),
      ];
    case "bob":
    case "long": {
      const long = avatar.hairstyle === "long";
      const end = long ? -2.35 : -1.02;
      return [
        scalp(rig, head, {
          thick: under(
            (angle, up) =>
              0.0125 +
              0.01 * smoothstep(0.1, 0.7, up) +
              0.007 * bell(Math.abs(angle) - 80, 30) -
              0.011 * bell(angle - 8, 5) * smoothstep(0.4, 0.75, up),
          ),
          clumps: long ? 17 : 15,
          comb: long ? 0.0065 : 0.0055,
          swirl: 0,
          along: long ? 32 : 26,
          across: 66,
          hang: (angle) =>
            mix(
              hairline(Math.abs(angle)),
              end +
                (long
                  ? 0.25 * bell(Math.abs(angle) - 80, 24)
                  : -0.08 * bell(Math.abs(angle) - 80, 24)),
              smoothstep(56, 74, Math.abs(angle)),
            ),
          flare: long
            ? curveThrough(
                [-2.4, -1.7, -1.1, -0.5, 0],
                [0.86, 1.06, 1.04, 1.02, 1],
              )
            : curveThrough([-1.15, -0.95, -0.55, 0], [0.86, 1.06, 1.08, 1]),
          ...(long ? { weights: hangingWeights(rig) } : {}),
        }),
      ];
    }
    case "curly":
      return [
        scalp(rig, head, {
          thick: under(
            (angle, up) =>
              0.017 +
              0.02 * smoothstep(0, 0.75, up) +
              0.007 * bell(angle, 70) * smoothstep(0.4, 0.7, up),
          ),
          curls: { size: 0.034, depth: pressed ? 0.006 : 0.03 },
          comb: 0.002,
          along: 24,
          across: 68,
        }),
      ];
    case "afro":
      return [
        scalp(rig, head, {
          thick: under(
            (angle, up) =>
              0.052 + 0.012 * smoothstep(0, 0.8, up) - 0.008 * bell(angle, 40),
          ),
          curls: { size: 0.02, depth: pressed ? 0.004 : 0.012 },
          comb: 0,
          along: 26,
          across: 68,
        }),
      ];
    case "ponytail": {
      const tie = off(180, 0.42, 0.024);
      const behind = (x: number, down: number, out: number): Vec3 => [
        tie[0] + x * s,
        tie[1] - down * s,
        tie[2] - out * s,
      ];
      return [
        scalp(rig, head, {
          thick: under(
            (_angle, up) => 0.0085 + 0.004 * smoothstep(0.2, 0.7, up),
          ),
          clumps: 21,
          comb: 0.0034,
          tips: 0.01,
          taper: 1.6,
        }),
        ...(
          [
            [0, 0.012, 1],
            [-0.017, 0, 0.8],
            [0.017, 0, 0.8],
            [-0.008, 0.02, 0.72],
            [0.01, 0.018, 0.68],
          ] as const
        ).map(([x, out, size], index) =>
          lock(
            index === 0 ? "ponytail" : `ponytail lock ${String(index)}`,
            [
              behind(0, 0, 0),
              behind(x * 0.7, -0.012, 0.03 + out),
              behind(x * 1.35, 0.06, 0.052 + out),
              behind(x * 1.2, 0.15, 0.04 + out * 0.7),
              behind(x * 0.4, 0.225 + size * 0.02, 0.014),
            ],
            [0.011, 0.023, 0.029, 0.021, 0.003].map(
              (width) => width * s * size,
            ),
            {
              facing: [0, 0.2, -1],
              flat: 0.8,
              along: 16,
              weights: hangingWeights(rig),
            },
          ),
        ),
        surface({
          name: "hair tie",
          bone: "head",
          tint: "secondary",
          finish: "fabric",
          across: 7,
          along: 14,
          point: sweep(
            Array.from({ length: 9 }, (_, index) => {
              const turn = (index / 8) * Math.PI * 2;
              return behind(
                Math.cos(turn) * 0.0155,
                -0.004 - Math.sin(turn) * 0.0155,
                0.012,
              );
            }),
            [0.005 * s],
            { loop: true },
          ),
        }),
      ];
    }
    case "bun": {
      const top = from(0, radii[1] / s + 0.026, -0.05);
      return [
        scalp(rig, head, {
          thick: under(
            (_angle, up) => 0.0085 + 0.005 * smoothstep(0.2, 0.7, up),
          ),
          clumps: 21,
          comb: 0.0034,
          tips: 0.01,
          taper: 1.6,
        }),
        // Wound round itself: a coil, tighter towards the top; let down
        // under a hat.
        ...(pressed ? [] : [0, 1, 2]).map((turn) => {
          const [wide, high, thick] = [
            [0.032, -0.008, 0.0225],
            [0.024, 0.014, 0.021],
            [0.009, 0.03, 0.018],
          ][turn] as [number, number, number];
          return surface({
            name: turn === 0 ? "bun" : `bun coil ${String(turn)}`,
            bone: "head",
            tint: "hair",
            finish: "hair",
            across: 9,
            along: 18,
            point: sweep(
              Array.from({ length: 11 }, (_, index) => {
                const angle = (index / 10) * Math.PI * 2 + turn * 2;
                return [
                  top[0] + Math.sin(angle) * wide * s,
                  top[1] + (high + Math.sin(angle * 0.5) * 0.006) * s,
                  top[2] + Math.cos(angle) * wide * s,
                ] as Vec3;
              }),
              [thick * s],
              { loop: true, facing: [0, 1, 0] },
            ),
            shade: ([, y]) =>
              mix(0.72, 1.08, smoothstep(-0.02, 0.02, (y - top[1]) / s - high)),
          });
        }),
      ];
    }
    case "braids":
      return [
        scalp(rig, head, {
          thick: under(
            (angle, up) =>
              0.0095 +
              0.004 * smoothstep(0.2, 0.7, up) -
              0.007 *
                bell(Math.abs(angle) > 90 ? 180 - Math.abs(angle) : angle, 5) *
                smoothstep(0.1, 0.4, up),
          ),
          clumps: 20,
          comb: 0.0036,
          swirl: 0,
          tips: 0.01,
          taper: 1.6,
        }),
        ...bothSides((sign, side) => {
          const root = off(sign * 118, -0.12, 0.012);
          // Three strands over and under each other, down to a tie.
          return [
            ...[0, 1, 2].map((strand) =>
              lock(
                strand === 0
                  ? `${side} braid`
                  : `${side} braid strand ${String(strand)}`,
                Array.from({ length: 19 }, (_, index) => {
                  const share = index / 18;
                  const turn =
                    share * Math.PI * 6.2 + (strand / 3) * Math.PI * 2;
                  const wide =
                    mix(0.0125, 0.0075, share) * smoothstep(1.02, 0.9, share);
                  return [
                    root[0] +
                      (sign * 0.012 * share + Math.sin(turn) * wide) * s,
                    root[1] - share * 0.235 * s,
                    root[2] +
                      (Math.sin(turn * 2) * wide * 0.42 +
                        0.03 * smoothstep(0.3, 1, share)) *
                        s,
                  ] as Vec3;
                }),
                [
                  0.0105, 0.0115, 0.0112, 0.011, 0.0106, 0.0102, 0.01, 0.0096,
                  0.0092, 0.009, 0.0086, 0.0082, 0.0078, 0.0076, 0.0072, 0.007,
                  0.0066, 0.006, 0.005,
                ].map((width) => width * s),
                {
                  flat: 0.85,
                  across: 6,
                  along: 32,
                  weights: hangingWeights(rig),
                },
              ),
            ),
            surface({
              name: `${side} braid tie`,
              bone: "head",
              tint: "secondary",
              finish: "fabric",
              across: 8,
              along: 6,
              weights: hangingWeights(rig),
              point: sweep(
                [0.226, 0.238].map((down) => [
                  root[0] + sign * 0.012 * s,
                  root[1] - down * s,
                  root[2] + 0.029 * s,
                ]),
                [0.0092 * s],
              ),
            }),
            lock(
              `${side} braid end`,
              [0.232, 0.255, 0.285].map((down) => [
                root[0] + sign * 0.012 * s,
                root[1] - down * s,
                root[2] + 0.029 * s,
              ]),
              [0.006, 0.0105, 0.002].map((width) => width * s),
              { along: 8, across: 7, weights: hangingWeights(rig) },
            ),
          ];
        }).flat(),
      ];
  }
}

/** How far past the head its hair reaches, for a cap, a hat or headphones over it. */
export function hairRadii(
  avatar: Avatar,
  rig: Rig,
  head: Head,
  pressed = avatar.accessories.includes("cap"),
): Vec3 {
  const grow = pressed
    ? 0.012
    : {
        bald: 0.003,
        crop: 0.01,
        short: 0.024,
        bob: 0.024,
        long: 0.024,
        curly: 0.05,
        ponytail: 0.013,
        bun: 0.014,
        afro: 0.068,
        braids: 0.014,
      }[avatar.hairstyle];
  return [
    head.radii[0] + grow * rig.scale,
    head.radii[1] + grow * rig.scale,
    head.radii[2] + grow * rig.scale,
  ];
}

/** Facial hair, grown on the Avatar's own jaw. */
export function facialHairShapes(
  avatar: Avatar,
  rig: Rig,
  head: Head,
): AvatarShape[] {
  const s = rig.scale;
  const { centre, radii, face, on } = head;
  /**
   * A beard's surface: from its upper edge, under the cheekbones and round
   * the mouth, down over the jaw to under the chin.
   */
  const jaw = (
    name: string,
    tint: Tint,
    thick: number,
    reach: number,
    upper: (angle: number) => number,
    clumps: number,
  ): AvatarShape => {
    const clumpAt = (angle: number, v: number) =>
      Math.abs(Math.sin(angle * clumps + noise(angle * 3, v * 2, 9))) ** 0.6;
    return surface({
      name,
      bone: "head",
      tint,
      finish: "hair",
      across: 34,
      along: 11,
      awayFrom: [centre[0], centre[1] - radii[1] * 0.4, centre[2]],
      point: (u, v, across, along) => {
        const angle = (u * 2 - 1) * reach * degrees;
        const column = Math.round(u * across);
        const row = Math.round(v * along);
        const side = Math.abs(angle) / (reach * degrees);
        const top = upper(Math.abs(angle) / degrees);
        const low = mix(-0.985, top - 0.1, smoothstep(0.86, 1, side));
        const edge = column === 0 || column === across || row === 0;
        const full = Math.sin(Math.PI * clamp(0.12 + v * 0.76)) ** 0.5;
        const lift = edge
          ? -0.002
          : thick * full * mix(1, 0.45, side) +
            (thick > 0.004 ? (clumpAt(angle, v) - 0.5) * 0.003 : 0);
        const y = centre[1] + mix(top, low, v) * radii[1];
        const [x, height, z] = face.point(angle, y, lift * s);
        // The chin's hair hangs a little below it.
        return [x, height - Math.max(thick - 0.004, 0) * v ** 3 * 1.1 * s, z];
      },
      shade: (_point, u, v) =>
        thick > 0.004
          ? mix(0.75, 1.05, clumpAt((u * 2 - 1) * reach * degrees, v))
          : 1,
    });
  };
  // Below the lip in the middle, up to the mouth's corners, then along the cheek.
  const full = curveThrough(
    [0, 9, 17, 27, 45, 66, 84],
    [-0.68, -0.66, -0.5, -0.34, -0.3, -0.12, 0.08],
  );
  const moustache = bothSides((sign, side) =>
    surface({
      name: sign === 1 ? "moustache" : `${side} moustache`,
      bone: "head",
      tint: "hair",
      finish: "hair",
      across: 9,
      along: 12,
      point: sweep(
        [
          on(0, -0.0505, 0.0012),
          on(sign * 0.01, -0.0515, 0.0028),
          on(sign * 0.021, -0.0565, 0.002),
          on(sign * 0.031, -0.066, 0.0002),
        ],
        [0.0045, 0.0072, 0.0062, 0.0012].map((width) => width * s),
        { flat: 0.6 },
      ),
      shade: (_point, u) => mix(0.85, 1.05, Math.abs(Math.sin(u * 9))),
    }),
  );
  switch (avatar.facialHair) {
    case "none":
      return [];
    case "stubble":
      return [
        jaw(
          "stubble",
          { mix: ["skin", "hair"], amount: 0.42 },
          0.0011,
          80,
          full,
          1,
        ),
      ];
    case "moustache":
      return moustache;
    case "beard":
      return [jaw("beard", "hair", 0.0135, 84, full, 11), ...moustache];
    case "goatee":
      return [
        jaw(
          "goatee",
          "hair",
          0.0095,
          21,
          curveThrough([0, 9, 17, 21], [-0.69, -0.67, -0.56, -0.5]),
          14,
        ),
        ...moustache,
      ];
  }
}
