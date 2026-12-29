import type { SeasonalActorId } from "@ai-office/shared";
import type { Avatar } from "@ai-office/shared/avatar";
import { seededRandom } from "@ai-office/shared/avatar";

import {
  armWeights,
  bareLegs,
  creased,
  legWeights,
  shoes,
} from "./avatar-body.ts";
import { hairRadii } from "./avatar-hair.ts";
import type { BoneName, Rig } from "./avatar-rig.ts";
import {
  bothSides,
  limbBones,
  surface,
  type AvatarShape,
  type Dress,
  type Tint,
} from "./avatar-shapes.ts";
import {
  angleAt,
  bell,
  clamp,
  mix,
  noise,
  shell,
  smoothstep,
  stackOf,
  sweep,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";
import {
  ball,
  blot,
  brim,
  cape,
  change,
  claws,
  features,
  fitting,
  fur,
  grip,
  hatStack,
  inHand,
  line,
  onFace,
  part,
  pointedEars,
  pointedHat,
  pole,
  ribbon,
  ringOf,
  skullFace,
  turnedInHand,
  underHat,
  without,
  type Fitting,
} from "./costume-parts.ts";

// The seasonal events' looks, all built from the Avatar kit at render time
// and never saved: each actor is an Avatar of its own with a Dress (Santa's
// coat, hat and sack, the Elf's ears, the Grinch's fur, the skeleton's
// bones, the ghost's sheet, the witch's broom, the mummy's bandages, the
// Reaper's scythe, the drunks' glasses); Halloween dresses each Agent in a
// costume, and New Year in a party hat. Their parts are in costume-parts.ts.

const white: Tint = { swatch: "#f7f5f0" };
const black: Tint = { swatch: "#1c1c1c" };
const red: Tint = { swatch: "#c0392b" };
const green: Tint = { swatch: "#2e8b57" };
/** Bright metal, polished rather than reflecting a room that is not there. */
const silver: Tint = { swatch: "#cfd6dc" };
const gold: Tint = { swatch: "#d4af37" };
const blood: Tint = { swatch: "#7a1c1c" };

/** A costume, given its wearer's clothes and measurements. */
const dressed =
  (
    make: (shapes: readonly AvatarShape[], fit: Fitting) => AvatarShape[],
  ): Dress =>
  (shapes, avatar, rig) =>
    make(shapes, fitting(avatar, rig));

/** Boots in place of the shoes, with a turned-over top `cuff`. */
function boots(
  shapes: readonly AvatarShape[],
  { rig, s, body }: Fitting,
  cuff: Tint,
  furry: boolean,
): AvatarShape[] {
  return [
    ...without(shapes, /(shoe|sole|insole|lace)/),
    ...shoes(rig, "boots", black),
    ...bothSides((sign, side) => {
      const leg = body.leg(side, sign);
      const shaft = stackOf(
        [0.07, 0.14, 0.22, 0.3].map((y, index) => {
          const wide = ([0.05, 0.056, 0.062, 0.066][index] ?? 0.06) * s;
          return {
            ...leg.section(y * s),
            width: wide,
            front: wide + 0.007 * s,
            back: wide,
          };
        }),
      );
      const shared = {
        bone: limbBones[side].Shin,
        weights: legWeights(rig, side),
      };
      const top = ringOf(16, (angle) => shaft.point(angle, 0.3 * s, 0.006 * s));
      return [
        surface({
          ...shared,
          name: `${side} boot`,
          tint: black,
          finish: "leather",
          across: 20,
          along: 9,
          point: shell(creased(shaft, 0.12 * s, 0.006 * s, sign, s), {
            top: () => 0.3 * s,
            bottom: () => 0.07 * s,
            lift: 0.004 * s,
          }),
        }),
        furry
          ? fur(`${side} boot cuff`, shared.bone, cuff, top, 0.017 * s, {
              weights: shared.weights,
              along: 26,
            })
          : surface({
              ...shared,
              name: `${side} boot cuff`,
              tint: cuff,
              finish: "leather",
              across: 7,
              along: 18,
              point: sweep(top, [0.011 * s], { loop: true, facing: [0, 1, 0] }),
            }),
      ];
    }).flat(),
  ];
}

/** A tunic over the clothes: belted, its skirt to `hem`, trimmed along it. */
function tunic(fit: Fitting, tint: Tint, hem: number) {
  const { cut, s } = fit;
  const { shape, on } = cut.jacket(
    "tunic",
    { tint, finish: "fabric" },
    {
      hem,
      lift: 0.0135,
      gap: () => 0.0004 * s,
      flare: 0.03,
      crease: 0.005,
    },
  );
  return { shape, on };
}

/** A leather belt and a big buckle, worn over `on`. */
function belt(
  { cut }: Fitting,
  on: ReturnType<typeof tunic>["on"],
  s: number,
): AvatarShape[] {
  const frame = (
    name: string,
    wide: number,
    high: number,
    lift: number,
    tint: Tint,
  ) =>
    cut.trim(
      name,
      { tint, finish: tint === black ? "leather" : "metal" },
      [
        { y: 1.035 + high, left: -wide, right: wide },
        { y: 1.035 - high, left: -wide, right: wide },
      ],
      lift,
      { on, across: 6, along: 6 },
    );
  return [
    cut.band(
      "belt",
      { tint: black, finish: "leather" },
      1.035 * s,
      0.05 * s,
      0.021,
      on,
    ),
    frame("buckle", 0.034, 0.03, 0.0265, gold),
    frame("buckle middle", 0.021, 0.018, 0.0285, black),
    frame("buckle pin", 0.004, 0.02, 0.0305, gold),
  ];
}

/** Santa's coat, hat, belt and boots, his own or stolen. */
function santaSuit(
  shapes: readonly AvatarShape[],
  fit: Fitting,
  fall: Vec3,
  tall: number,
): AvatarShape[] {
  const { avatar, rig, s, weights, body } = fit;
  const coat = tunic(fit, red, 0.76);
  const hat = pointedHat(fit, {
    name: "santa hat",
    tint: red,
    tall,
    fall: [fall[0] * s, fall[1] * s, fall[2] * s],
    soft: 0.16,
    sits: 0.42,
  });
  return [
    ...boots(
      [
        ...underHat(without(shapes, /(cuff|pelvis|trouser)/), avatar, rig),
        ...fit.cut.trousers({ tint: red, finish: "fabric" }, { to: 0.26 }),
      ],
      fit,
      white,
      true,
    ),
    coat.shape,
    fur(
      "coat hem",
      "hips",
      white,
      ringOf(26, (angle) => coat.on.point(angle, 0.765 * s, 0.018 * s)),
      0.021 * s,
      { weights, along: 44 },
    ),
    fur(
      "coat front",
      "chest",
      white,
      [1.372, 1.27, 1.18, 1.08, 0.98, 0.88, 0.78].map((y) =>
        coat.on.facing(0, y * s, 0.015 * s),
      ),
      0.017 * s,
      { loop: false, weights, along: 40 },
    ),
    fur(
      "coat collar",
      "chest",
      white,
      ringOf(18, (angle) => fit.cut.collarAt(angle, 0.012, 0.008)),
      0.021 * s,
      { along: 36 },
    ),
    ...belt(fit, coat.on, s),
    ...bothSides((sign, side) => {
      const arm = body.arm(side, sign);
      return fur(
        `${side} coat cuff`,
        limbBones[side].Forearm,
        white,
        ringOf(14, (angle) => arm.point(angle, 0.826 * s, 0.009 * s)),
        0.0165 * s,
        { along: 24 },
      );
    }),
    hat.shape,
    fur(
      "santa hat trim",
      "head",
      white,
      ringOf(20, (angle) => hat.rim(angle, 0.004 * s, 0.004 * s)),
      0.0205 * s,
    ),
    ball("santa hat pompom", "head", white, hat.tip, 0.029 * s),
  ];
}

const base: Avatar = {
  version: 1,
  presentation: "male",
  bodyShape: "average",
  face: "oval",
  hairstyle: "short",
  hairColour: "#1c1c1c",
  skinTone: "#e0ac69",
  facialHair: "none",
  glasses: "none",
  accessories: [],
  outfit: {
    style: "t-shirt",
    primaryColour: "#2b2b2b",
    secondaryColour: "#2b2b2b",
  },
  deskMascot: "cactus",
  deskItems: [],
};

/** Each actor: the Avatar it is built on, and its Dress. */
export const actorLooks: Readonly<
  Record<SeasonalActorId, { readonly avatar: Avatar; readonly dress: Dress }>
> = {
  santa: {
    avatar: {
      ...base,
      bodyShape: "broad",
      face: "round",
      hairColour: "#f2f2f2",
      skinTone: "#f1c27d",
      facialHair: "beard",
      glasses: "round",
      outfit: {
        style: "sweater",
        primaryColour: "#c0392b",
        secondaryColour: "#f7f5f0",
      },
    },
    // His coat, trimmed with fur, and a full sack over his shoulder.
    dress: dressed((shapes, fit) => {
      const { s, rig } = fit;
      const [cx, cy, cz] = [0.05 * s, 1.13 * s, -0.27 * s];
      const sacking: Tint = { swatch: "#8b5a2b" };
      return [
        ...santaSuit(shapes, fit, [0.1, -0.08, -0.05], 0.3),
        surface({
          name: "sack",
          bone: "chest",
          tint: sacking,
          finish: "denim",
          across: 30,
          along: 20,
          // Fat below, gathered in to its neck.
          point: (u, v) => {
            const angle = angleAt(u);
            const up = 1 - v * 2;
            const fat =
              Math.sqrt(Math.max(1 - Math.abs(up) ** 2.6, 0)) *
              mix(1.06, 0.6, smoothstep(0, 1, up));
            const lump =
              1 +
              0.07 * noise(Math.sin(angle) * 2, up * 3, Math.cos(angle) * 2) +
              0.03 * Math.sin(angle * 9) * smoothstep(0.2, 0.9, up);
            return [
              cx + Math.sin(angle) * 0.2 * s * fat * lump + up * 0.04 * s,
              cy + up * 0.25 * s,
              cz +
                Math.cos(angle) * 0.155 * s * fat * lump +
                smoothstep(0.4, 1, up) * 0.1 * s,
            ];
          },
          shade: (_point, u, v) =>
            mix(
              1,
              0.85 + 0.15 * Math.sin(angleAt(u) * 9),
              smoothstep(0.4, 0.05, v),
            ),
        }),
        // Its rope, over the shoulder.
        surface({
          name: "sack rope",
          bone: "chest",
          tint: { swatch: "#c9a45c" },
          finish: "knit",
          across: 7,
          along: 24,
          point: sweep(
            [
              [cx + 0.045 * s, cy + 0.225 * s, cz + 0.1 * s],
              [0.1 * s, 1.385 * s, -0.09 * s],
              [0.1 * s * rig.build.shoulders, 1.39 * s, 0.01 * s],
              fit.body.torso.facing(0.105 * s, 1.28 * s, 0.026 * s),
              fit.body.torso.facing(0.09 * s, 1.17 * s, 0.024 * s),
            ],
            [0.0095 * s],
          ),
        }),
      ];
    }),
  },
  elf: {
    avatar: {
      ...base,
      presentation: "androgynous",
      bodyShape: "slim",
      face: "heart",
      hairstyle: "bob",
      hairColour: "#c26a2b",
      skinTone: "#f1c27d",
      outfit: {
        style: "sweater",
        primaryColour: "#2e8b57",
        secondaryColour: "#c0392b",
      },
    },
    // A pointed hat with a bell, pointed ears, a jagged collar and tunic,
    // striped tights and curled shoes.
    dress: dressed((shapes, fit) => {
      const { avatar, rig, s, cut, body, weights } = fit;
      const coat = tunic(fit, green, 0.8);
      const hat = pointedHat(fit, {
        name: "elf hat",
        tint: green,
        tall: 0.31,
        fall: [-0.09 * s, -0.03 * s, -0.12 * s],
        soft: 0.12,
        sits: 0.44,
      });
      const points = (
        name: string,
        tint: Tint,
        count: number,
        at: (angle: number, v: number) => Vec3,
        bound?: typeof weights,
      ) =>
        surface({
          name,
          bone: "chest",
          tint,
          finish: "fabric",
          across: count * 4,
          along: 5,
          awayFrom: [0, 1.1 * s, 0],
          ...(bound === undefined ? {} : { weights: bound }),
          point: (u, v) => {
            const angle = angleAt(u);
            const tooth =
              Math.abs(
                ((((((angle / Math.PI) * count) / 2) % 1) + 1) % 1) - 0.5,
              ) * 2;
            return at(angle, v * mix(0.35, 1, tooth));
          },
        });
      return [
        ...without(
          change(underHat(shapes, avatar, rig), /pelvis/, { tint: red }),
          /(shoe|sole|lace|sweater hem|collar|trouser)/,
        ),
        ...bareLegs(body, 0.87 * s).map((leg) => ({
          ...leg,
          name: leg.name.replace("bare leg", "tights"),
          tint: red,
          finish: "knit" as const,
        })),
        coat.shape,
        points(
          "tunic points",
          red,
          14,
          (angle, v) =>
            coat.on.point(angle, mix(0.845, 0.75, v) * s, 0.0175 * s),
          weights,
        ),
        points("collar points", red, 9, (angle, v) =>
          cut.collarAt(angle, -0.004 + v * 0.091, 0.022 - v ** 1.6 * 0.056),
        ),
        ...belt(fit, coat.on, s),
        hat.shape,
        surface({
          name: "elf hat cuff",
          bone: "head",
          tint: red,
          finish: "fabric",
          across: 9,
          along: 30,
          point: sweep(
            ringOf(20, (angle) => hat.rim(angle, 0.003 * s, 0.01 * s)),
            [0.017 * s],
            {
              loop: true,
              facing: [0, 1, 0],
              flat: 1.2,
            },
          ),
        }),
        ball("elf hat bell", "head", gold, hat.tip, 0.02 * s, "metal"),
        ...pointedEars(
          fit,
          "skin",
          { blend: "skin", towards: "#a63a3a", amount: 0.3 },
          {
            root: [0.09, -0.01, -0.012],
            tip: [0.185, 0.045, -0.035],
            wide: 0.027,
          },
        ),
        ...bothSides((sign, side) => [
          // Tights, in rings.
          ...Array.from({ length: 7 }, (_, index) => {
            const y = (0.13 + index * 0.085) * s;

            return ribbon(
              `${side} tights stripe ${String(index + 1)}`,
              limbBones[side].Shin,
              white,
              body.leg(side, sign),
              (v) => [angleAt(v), y],
              0.038 * s,
              0.0025 * s,
              {
                weights: legWeights(rig, side),
                along: 18,
              },
            );
          }),
          ...curledShoe(rig, side, green),
        ]).flat(),
      ];
    }),
  },
  grinch: {
    avatar: {
      ...base,
      bodyShape: "slim",
      face: "long",
      hairstyle: "bald",
      skinTone: "#6fa83a",
      outfit: {
        style: "sweater",
        primaryColour: "#c0392b",
        secondaryColour: "#f7f5f0",
      },
    },
    // Green and furry in a stolen Santa suit, with yellow eyes and a sly grin.
    dress: dressed((shapes, fit) => {
      const { s, head } = fit;
      const pelt: Tint = { swatch: "#5a8f2e" };
      const tuft = (name: string, points: readonly Vec3[], width: number) =>
        surface({
          name,
          bone: "head",
          tint: pelt,
          finish: "hair",
          across: 7,
          along: 9,
          point: sweep(points, [width * s, width * 0.8 * s, 0.001 * s], {
            flat: 0.6,
          }),
        });
      const furry = change(
        change(
          change(shapes, /eye white/, { tint: { swatch: "#e8d33f" } }),
          /(left|right) eye$/,
          { tint: { swatch: "#a3271b" } },
        ),
        /^(head|neck|(left|right) (ear|hand|thumb|finger.*|upper lid|lower lid))$/,
        { finish: "curls" },
      );
      return [
        ...santaSuit(
          without(furry, /(lip|mouth|brow)/),
          fit,
          [-0.13, -0.06, -0.04],
          0.33,
        ),
        ...bothSides((sign, side) => [
          // Brows that sweep up and out, and tufts at the cheeks.
          line(
            fit,
            `${side} brow`,
            pelt,
            [
              [sign * 0.01, 0.026],
              [sign * 0.03, 0.04],
              [sign * 0.058, 0.056],
            ],
            [0.0062, 0.0075, 0.0015],
            0.002,
            "hair",
          ),
          ...[0, 1, 2].map((index) =>
            tuft(
              `${side} cheek tuft ${String(index + 1)}`,
              [
                head.on(sign * 0.075, -0.03 - index * 0.022, -0.002),
                head.on(sign * 0.084, -0.045 - index * 0.022, 0.001),
                [
                  head.centre[0] + sign * (0.118 - index * 0.012) * s,
                  head.centre[1] - (0.078 + index * 0.024) * s,
                  head.centre[2] + 0.03 * s,
                ],
              ],
              0.0125,
            ),
          ),
          line(
            fit,
            `${side} smile line`,
            { blend: "skin", towards: "#23400f", amount: 0.6 },
            [
              [sign * 0.036, -0.03],
              [sign * 0.052, -0.046],
              [sign * 0.05, -0.062],
            ],
            [0.001, 0.0022, 0.001],
            0.001,
          ),
        ]).flat(),
        // The grin, curling up further on one side.
        line(
          fit,
          "sly grin",
          { swatch: "#1f3a0c" },
          [
            [-0.05, -0.044],
            [-0.03, -0.062],
            [0, -0.069],
            [0.032, -0.06],
            [0.058, -0.034],
          ],
          [0.0012, 0.0032, 0.0036, 0.0032, 0.0012],
          0.0022,
        ),
        // A flat, wide nose and a round belly.
        onFace(
          fit,
          "snub nose",
          { blend: "skin", towards: "#23400f", amount: 0.35 },
          [0, -0.028, 0.001],
          [0.0145, 0.009, 0.0075],
          "skin",
        ),
      ];
    }),
  },
  skeleton: {
    avatar: {
      ...base,
      bodyShape: "slim",
      face: "long",
      hairstyle: "bald",
      skinTone: "#e8e4da",
      outfit: {
        style: "turtleneck",
        primaryColour: "#1c1c1c",
        secondaryColour: "#1c1c1c",
      },
    },
    // Every bone in its place over black.
    dress: dressed((shapes, fit) => [
      ...without(
        shapes,
        new RegExp(`${features.source}|belt|(left|right) ear$`),
      ),
      ...skullFace(fit, "skin"),
      ...bones(fit),
    ]),
  },
  vampire: {
    avatar: {
      ...base,
      bodyShape: "slim",
      face: "long",
      hairstyle: "short",
      skinTone: "#f2efe6",
      outfit: {
        style: "waistcoat",
        primaryColour: "#8c2f39",
        secondaryColour: "#1c1c1c",
      },
    },
    // A lined cape with a tall collar, a widow's peak, red eyes and fangs.
    dress: dressed((shapes, fit) => {
      const { s, head } = fit;
      const sleek = change(
        change(without(shapes, /(fringe|bare arm)/), /(left|right) eye$/, {
          tint: { swatch: "#a3271b" },
        }),
        /lip/,
        { tint: { swatch: "#8c2f39" } },
      );
      return [
        ...sleek,
        ...fit.cut.sleeves(
          { tint: "paper", finish: "fabric" },
          { lift: 0.007, cuff: { tint: "paper", finish: "fabric" } },
        ),
        ...cape(fit, black, red, { collar: true }),
        surface({
          name: "widow's peak",
          bone: "head",
          tint: "hair",
          finish: "hair",
          across: 9,
          along: 9,
          point: sweep(
            [
              head.on(0, 0.105, 0.004),
              head.on(0, 0.084, 0.0045),
              head.on(0, 0.06, 0.0005),
            ],
            [0.03 * s, 0.021 * s, 0.001 * s],
            { flat: 0.3 },
          ),
        }),
        ...bothSides((sign, side) =>
          surface({
            name: `${side} fang`,
            bone: "head",
            tint: white,
            finish: "plastic",
            across: 6,
            along: 6,
            point: sweep(
              [
                head.on(sign * 0.0115, -0.0635, 0.0035),
                head.on(sign * 0.011, -0.071, 0.0055),
                head.on(sign * 0.0105, -0.079, 0.0055),
              ],
              [0.0031 * s, 0.0025 * s, 0.0004 * s],
            ),
          }),
        ),
        ball(
          "medallion",
          "chest",
          gold,
          fit.body.torso.facing(0, 1.17 * s, 0.024 * s),
          0.0175 * s,
          "metal",
        ),
        ball(
          "medallion stone",
          "chest",
          red,
          fit.body.torso.facing(0, 1.17 * s, 0.036 * s),
          0.0095 * s,
          "leather",
        ),
      ];
    }),
  },
  ghost: {
    avatar: { ...base, hairstyle: "bald", skinTone: "#f7f5f0" },
    // Under a sheet: nothing of the Avatar shows but the sheet, falling in
    // folds from its head and shoulders, and the holes for its eyes.
    dress: dressed((_shapes, fit) => {
      const { s, rig, head } = fit;
      const [, cy, cz] = head.centre;
      const [rx, ry, rz] = head.radii;
      const top = cy + ry + 0.012 * s;
      const sheet = stackOf(
        [
          { y: 0.05 * s, width: 0.36 * s, front: 0.34 * s, back: 0.36 * s },
          { y: 0.6 * s, width: 0.285 * s, front: 0.245 * s, back: 0.26 * s },
          { y: 1.05 * s, width: 0.25 * s, front: 0.19 * s, back: 0.19 * s },
          { y: 1.29 * s, width: 0.232 * s, front: 0.145 * s, back: 0.15 * s },
          { y: 1.36 * s, width: 0.165 * s, front: 0.122 * s, back: 0.125 * s },
          {
            y: cy - ry * 0.72,
            width: 0.106 * s,
            front: 0.122 * s,
            back: 0.108 * s,
          },
          {
            y: cy - ry * 0.3,
            width: rx * 1.09,
            front: rz * 1.13,
            back: rz * 1.1,
            z: cz * 0.8,
          },
          ...[0.1, 0.4, 0.65, 0.82, 0.93, 0.985, 1].map((up) => {
            const round = Math.sqrt(Math.max(1 - up ** 2.3, 0));
            return {
              y: cy + (top - cy) * up,
              width: rx * 1.12 * round,
              front: rz * 1.13 * round,
              back: rz * 1.12 * round,
              z: cz,
            };
          }),
        ],
        ([x, y, z], angle) => {
          const down = smoothstep(1.34 * s, 0.1 * s, y);
          const fold =
            (Math.cos(angle * 9 + 0.6 * Math.sin(angle * 2)) * 0.075 +
              noise(Math.sin(angle) * 2, y * 3, Math.cos(angle) * 2) * 0.06) *
              down +
            Math.cos(angle * 7) *
              0.014 *
              smoothstep(1.2 * s, 1.38 * s, y) *
              smoothstep(cy, 1.4 * s, y);
          return [x * (1 + fold), y, z * (1 + fold)];
        },
      );
      const foldShade = (angle: number, y: number) =>
        1 -
        0.2 *
          smoothstep(1.34 * s, 0.4 * s, y) *
          (0.5 - 0.5 * Math.cos(angle * 9 + 0.6 * Math.sin(angle * 2)));
      const hole = (
        name: string,
        x: number,
        y: number,
        wide: number,
        high: number,
      ) =>
        blot(
          name,
          "head",
          black,
          sheet,
          [x * s, cy + y * s],
          [wide * s, high * s],
          0.0025 * s,
          { rough: 0.12 },
        );
      return [
        surface({
          name: "sheet",
          bone: "spine",
          tint: white,
          finish: "fabric",
          across: 84,
          along: 44,
          weights: ([, y]) => {
            const up = smoothstep(1.36 * s, 1.5 * s, y);
            const low = smoothstep(1.2 * s, rig.joints.hips[1], y);
            return [
              ["head", up],
              ["chest", (1 - up) * (1 - low)],
              ["hips", (1 - up) * low],
            ];
          },
          point: (u, v) => {
            const angle = angleAt(u);
            // The hem hangs unevenly, and the crown's rows gather.
            const hem =
              (0.06 +
                0.045 * Math.cos(angle * 9 + 0.6 * Math.sin(angle * 2)) +
                0.02 * Math.sin(angle * 4)) *
              s;
            const down =
              v < 0.35
                ? 1 - Math.cos((v / 0.35) * (Math.PI / 2))
                : 1 + (v - 0.35) / 0.65;
            const neck = 1.42 * s;
            return sheet.point(
              angle,
              down <= 1 ? mix(top, neck, down) : mix(neck, hem, down - 1),
            );
          },
          shade: ([, y], u) => foldShade(angleAt(u), y),
        }),
        hole("left eye", 0.037, 0.014, 0.0185, 0.03),
        hole("right eye", -0.037, 0.014, 0.0185, 0.03),
        hole("mouth", 0, -0.052, 0.019, 0.027),
      ];
    }),
  },
  slasher: {
    avatar: {
      ...base,
      bodyShape: "broad",
      hairstyle: "crop",
      hairColour: "#4a3021",
      outfit: {
        style: "tracksuit",
        primaryColour: "#4a4f3a",
        secondaryColour: "#3a3f2c",
      },
    },
    // A boiler suit and a scuffed white mask with dark holes, strapped on.
    dress: dressed((shapes, fit) => {
      const { s, head } = fit;
      const [cx, cy, cz] = head.centre;
      const mask = (angle: number, up: number, lift: number) =>
        head.skull.point(angle, cy + up * head.radii[1], lift * s);
      return [
        ...change(
          without(shapes, new RegExp(`${features.source}|stripe|lace`)),
          /(shoe|sole)/,
          { tint: black, finish: "leather" },
        ),
        surface({
          name: "mask",
          bone: "head",
          tint: white,
          finish: "plastic",
          across: 34,
          along: 26,
          awayFrom: [cx, cy, cz],
          point: (u, v) => {
            const wide = 1.22 * Math.sin(Math.PI * mix(0.12, 0.86, v)) ** 0.35;
            const angle = (u * 2 - 1) * wide;
            const up = mix(0.66, -0.97, v);
            const x = Math.sin(angle);
            const nose =
              0.017 *
              bell(x, 0.13) *
              smoothstep(0.2, -0.24, up) *
              smoothstep(-0.42, -0.24, up);
            const brow = 0.005 * bell(up - 0.28, 0.12);
            const cheek =
              0.006 * bell(Math.abs(x) - 0.42, 0.2) * bell(up + 0.2, 0.2);
            const edge = u < 0.001 || u > 0.999 || v < 0.001 || v > 0.999;
            return mask(angle, up, edge ? 0.002 : 0.0145 + nose + brow + cheek);
          },
          shade: ([x, y]) =>
            0.95 +
            0.09 * noise(x * 60, y * 60, 3) -
            0.12 * smoothstep(0.55, 1, noise(x * 24, y * 90, 8)),
        }),
        ...bothSides((sign, side) => [
          onFace(
            fit,
            `${side} mask eye`,
            black,
            [sign * 0.0345, 0.008, 0.019],
            [0.0185, 0.0135, 0.0105],
            "fabric",
            sign * 0.22,
          ),
          ...[0, 1, 2].map((index) =>
            onFace(
              fit,
              `${side} vent ${String(index + 1)}`,
              black,
              [sign * (0.026 + index * 0.012), -0.055 + index * 0.006, 0.0135],
              [0.0028, 0.0028, 0.003],
              "fabric",
            ),
          ),
          line(
            fit,
            `${side} mask mark`,
            blood,
            [
              [sign * 0.04, -0.014],
              [sign * 0.05, -0.032],
              [sign * 0.05, -0.05],
            ],
            [0.0055, 0.0035, 0.0005],
            0.0165,
            "plastic",
          ),
        ]).flat(),
        line(
          fit,
          "mask mouth",
          black,
          [
            [-0.02, -0.069],
            [0, -0.071],
            [0.02, -0.069],
          ],
          [0.0012, 0.0028, 0.0012],
          0.0145,
          "fabric",
        ),
        ribbon(
          "mask strap",
          "head",
          black,
          head.skull,
          (v) => [mix(1.1, 2 * Math.PI - 1.1, v), cy + 0.012 * s],
          0.017 * s,
          0.0135 * s,
          { finish: "leather", along: 30 },
        ),
      ];
    }),
  },
  "night-stalker": {
    avatar: {
      ...base,
      bodyShape: "slim",
      face: "long",
      hairstyle: "short",
      hairColour: "#4a3021",
      skinTone: "#c68642",
      facialHair: "stubble",
      outfit: {
        style: "sweater",
        primaryColour: "#5b4b8a",
        secondaryColour: "#2b2b2b",
      },
    },
    // A battered wide-brimmed hat, a striped jumper and bladed fingers.
    dress: dressed((shapes, fit) => {
      const { avatar, rig, s, cut, body, head } = fit;
      const felt: Tint = { swatch: "#4a3021" };
      const stripe = { tint: { swatch: "#2b2b2b" }, finish: "knit" } as const;
      const hide: Tint = { swatch: "#5a3a1f" };
      const hat = pointedHat(fit, {
        name: "",
        tint: felt,
        tall: 0.1,
        sits: 0.46,
      });
      const over = hairRadii(avatar, rig, head, true);
      const wrist = rig.joints.rightHand;
      return [
        ...change(
          underHat(shapes, avatar, rig),
          /^right (hand|thumb|finger.*)$/,
          { tint: hide, finish: "leather" },
        ),
        surface({
          name: "hat crown",
          bone: "head",
          tint: felt,
          finish: "fabric",
          across: 32,
          along: 14,
          // Pinched in front and creased along the top.
          point: (u, v) => {
            const angle = angleAt(u);
            const up = 1 - v;
            const tall = 0.105 * s;
            const round =
              up > 0.8
                ? Math.sqrt(Math.max(1 - ((up - 0.8) / 0.2) ** 2, 0))
                : 1;
            const [x, y, z] = hat.rim(angle, 0, Math.min(up * 1.15, 1) * tall);
            const narrow = (1 - 0.14 * up) * round;
            const pinch =
              1 -
              0.2 *
                bell(Math.abs(Math.sin(angle)) - 0.55, 0.3) *
                smoothstep(0, 1, Math.cos(angle)) *
                up;
            const crease =
              0.022 *
              s *
              bell(((x * narrow) / over[0]) * 1.2, 0.4) *
              smoothstep(0.75, 1, up);
            return [
              head.centre[0] + (x - head.centre[0]) * narrow * pinch,
              y - crease,
              head.centre[2] + (z - head.centre[2]) * narrow * pinch,
            ];
          },
        }),
        surface({
          name: "hat band",
          bone: "head",
          tint: black,
          finish: "fabric",
          across: 7,
          along: 28,
          point: sweep(
            ringOf(20, (angle) => hat.rim(angle, 0.0005 * s, 0.013 * s)),
            [0.0135 * s],
            { loop: true, facing: [0, 1, 0], flat: 1 },
          ),
          shade: () => 0.9,
        }),
        brim(
          fit,
          "hat brim",
          felt,
          hat.rim,
          0.078,
          (angle) =>
            0.022 * Math.sin(angle) ** 2 - 0.02 * Math.max(Math.cos(angle), 0),
        ),
        ...[1.255, 1.165, 1.075, 0.985].map((y, index) =>
          cut.band(
            `stripe ${String(index + 1)}`,
            stripe,
            y * s,
            0.036 * s,
            0.0115,
            cut.worn(0.0065, 1),
          ),
        ),
        ...bothSides((sign, side) =>
          [1.19, 1.09, 0.98, 0.89].map((y, index) =>
            ribbon(
              `${side} sleeve stripe ${String(index + 1)}`,
              limbBones[side].UpperArm,
              stripe.tint,
              body.arm(side, sign),
              (v) => [angleAt(v), y * s],
              0.034 * s,
              0.0145 * s,
              {
                finish: "knit",
                weights: armWeights(rig, side),
                along: 18,
              },
            ),
          ),
        ).flat(),
        // A leather glove, plated, with a blade along each finger.
        part({
          name: "glove plate",
          kind: "box",
          bone: "rightHand",
          tint: "metal-dark",
          finish: "metal",
          at: [wrist[0] - 0.0175 * s, wrist[1] - 0.034 * s, wrist[2]],
          size: [0.006 * s, 0.038 * s, 0.058 * s],
        }),
        ...[0.026, 0.009, -0.008, -0.024].map((z, index) =>
          surface({
            name: `blade ${String(index + 1)}`,
            bone: "rightHand",
            tint: silver,
            finish: "leather",
            across: 6,
            along: 12,
            point: sweep(
              [
                [-0.012, -0.055, z],
                [-0.006, -0.1, z * 1.05],
                [0.006, -0.15, z * 1.2],
                [0.026, -0.205, z * 1.35],
              ].map(
                ([x = 0, y = 0, ahead = 0]) =>
                  [
                    wrist[0] + x * s,
                    wrist[1] + y * s,
                    wrist[2] + ahead * s,
                  ] as Vec3,
              ),
              [0.004, 0.0068, 0.0062, 0.0006].map((width) => width * s),
              { flat: 0.28, facing: [1, 0, 0] },
            ),
          }),
        ),
      ];
    }),
  },
  "creepy-clown": {
    avatar: {
      ...base,
      face: "round",
      hairstyle: "afro",
      hairColour: "#e07a5f",
      skinTone: "#f7f5f0",
      outfit: {
        style: "overalls",
        primaryColour: "#d64f8f",
        secondaryColour: "#d98e04",
      },
    },
    // A red nose and a painted grin, a ruff and pompoms down the front.
    dress: dressed((shapes, fit) => {
      const { s, cut, weights, body } = fit;
      const paint: Tint = { swatch: "#2e6fd8" };
      return [
        ...change(without(shapes, /(lip|mouth|collar)/), /(shoe|insole)/, {
          tint: red,
          finish: "leather",
        }),
        ...bothSides((sign, side) => [
          line(
            fit,
            `${side} eye paint above`,
            paint,
            [
              [sign * 0.034, 0.028],
              [sign * 0.035, 0.048],
              [sign * 0.036, 0.074],
            ],
            [0.0095, 0.007, 0.0004],
            0.0012,
          ),
          line(
            fit,
            `${side} eye paint below`,
            paint,
            [
              [sign * 0.036, -0.014],
              [sign * 0.037, -0.03],
              [sign * 0.038, -0.048],
            ],
            [0.0085, 0.006, 0.0004],
            0.0008,
          ),
        ]).flat(),
        // The grin's paint runs up past the cheeks, over a dark line of teeth.
        line(
          fit,
          "grin paint",
          red,
          [
            [-0.064, -0.028],
            [-0.044, -0.056],
            [0, -0.069],
            [0.044, -0.056],
            [0.064, -0.028],
          ],
          [0.001, 0.0085, 0.0135, 0.0085, 0.001],
          0.0012,
        ),
        line(
          fit,
          "grin",
          black,
          [
            [-0.042, -0.054],
            [-0.02, -0.0635],
            [0, -0.066],
            [0.02, -0.0635],
            [0.042, -0.054],
          ],
          [0.0006, 0.0042, 0.0062, 0.0042, 0.0006],
          0.0065,
        ),
        ...Array.from({ length: 7 }, (_, index) => {
          const x = (index - 3) * 0.0085;
          return onFace(
            fit,
            `tooth ${String(index + 1)}`,
            white,
            [x, -0.0615 + Math.abs(x) * 0.25, 0.0105],
            [0.0033, 0.0038 - Math.abs(x) * 0.05, 0.0022],
          );
        }),
        ball(
          "nose",
          "head",
          red,
          fit.head.on(0, -0.03, 0.012),
          0.0205 * s,
          "leather",
        ),
        // Two tiers of ruffles round the neck.
        ...[0, 1].map((tier) =>
          surface({
            name: `ruff ${String(tier + 1)}`,
            bone: "chest",
            tint: tier === 0 ? white : { swatch: "#ffe066" },
            finish: "fabric",
            across: 80,
            along: 6,
            point: (u, v) => {
              const angle = angleAt(u);
              const out = Math.sin(Math.PI * v) ** 0.7;
              const ruffle = Math.cos(angle * 15 + tier * 2) * out;
              return cut.collarAt(
                angle,
                0.002 + out * (0.085 - tier * 0.024),
                0.004 +
                  tier * 0.018 +
                  ruffle * 0.0135 +
                  (v < 0.5 ? 0.003 : -0.003) -
                  out * 0.012,
              );
            },
            shade: (_point, u, v) =>
              mix(
                1,
                0.86 + 0.14 * Math.cos(angleAt(u) * 15 + tier * 2),
                Math.sin(Math.PI * v),
              ),
          }),
        ),
        ...[1.225, 1.13, 1.035].map((y, index) =>
          ball(
            `pompom ${String(index + 1)}`,
            "chest",
            { swatch: "#ffe066" },
            body.torso.facing(0, y * s, 0.032 * s),
            0.0265 * s,
            "curls",
            weights,
          ),
        ),
      ];
    }),
  },
  werewolf: {
    avatar: {
      ...base,
      bodyShape: "broad",
      face: "square",
      hairstyle: "curly",
      hairColour: "#4a3021",
      skinTone: "#7a5434",
      facialHair: "beard",
      outfit: {
        style: "shirt",
        primaryColour: "#8c2f39",
        secondaryColour: "#2b2b2b",
      },
    },
    // Wolf's ears, a muzzle with fangs, claws and a tail, in a torn shirt.
    dress: dressed((shapes, fit) => {
      const { s, head, rig, body } = fit;
      const pelt: Tint = { swatch: "#4a3021" };
      const muzzle: Tint = { swatch: "#8b6a4a" };
      const from = (x: number, y: number, z: number): Vec3 => {
        const [cx, cy] = head.centre;
        return [cx + x * s, cy + y * s, head.on(0, y)[2] + z * s];
      };
      const hips = rig.joints.hips;
      return [
        ...change(
          change(
            without(shapes, /(lip|mouth|moustache|nostril)/),
            /(left|right) eye$/,
            { tint: { swatch: "#e0a21b" } },
          ),
          /^(head|neck|(left|right) (ear|hand|thumb|finger.*|upper lid|lower lid))$/,
          { finish: "curls" },
        ),
        ...pointedEars(
          fit,
          pelt,
          { swatch: "#a0705a" },
          {
            root: [0.062, 0.125, -0.012],
            tip: [0.098, 0.232, -0.022],
            wide: 0.036,
            finish: "curls",
          },
        ),
        surface({
          name: "snout",
          bone: "head",
          tint: muzzle,
          finish: "curls",
          across: 18,
          along: 12,
          point: sweep(
            [
              from(0, -0.028, -0.032),
              from(0, -0.034, 0.008),
              from(0, -0.04, 0.038),
              from(0, -0.042, 0.049),
            ],
            [0.041, 0.034, 0.0255, 0.0185].map((width) => width * s),
            { flat: 0.74, facing: [0, 1, 0] },
          ),
        }),
        surface({
          name: "lower jaw",
          bone: "head",
          tint: muzzle,
          finish: "curls",
          across: 14,
          along: 10,
          point: sweep(
            [
              from(0, -0.07, -0.022),
              from(0, -0.0735, 0.01),
              from(0, -0.0735, 0.034),
            ],
            [0.03, 0.025, 0.0145].map((width) => width * s),
            { flat: 0.45, facing: [0, 1, 0] },
          ),
          shade: () => 0.86,
        }),
        part({
          name: "wolf nose",
          kind: "ellipsoid",
          bone: "head",
          tint: black,
          finish: "leather",
          at: from(0, -0.0275, 0.05),
          radii: [0.0145 * s, 0.0105 * s, 0.0105 * s],
        }),
        ...bothSides((sign, side) =>
          [
            [0.0135, 0.034, 0.015],
            [0.0225, 0.018, 0.0085],
          ].map(([x = 0, z = 0, long = 0], index) =>
            surface({
              name: `${side} fang ${String(index + 1)}`,
              bone: "head",
              tint: white,
              finish: "plastic",
              across: 6,
              along: 6,
              point: sweep(
                [
                  from(sign * x, -0.053, z),
                  from(sign * x, -0.053 - long * 0.6, z + 0.002),
                  from(sign * x * 0.97, -0.053 - long, z + 0.001),
                ],
                [0.0036 * s, 0.0028 * s, 0.0004 * s],
              ),
            }),
          ),
        ).flat(),
        ...claws(fit, { swatch: "#e8e4da" }, 0.026),
        // Tears in the shirt, with fur showing through.
        ...(
          [
            [0.07, 1.17, 0.4],
            [0.094, 1.165, 0.4],
            [-0.08, 1.09, -0.35],
          ] as const
        ).map(([x, y, tilt], index) =>
          surface({
            name: `tear ${String(index + 1)}`,
            bone: "chest",
            tint: pelt,
            finish: "curls",
            across: 6,
            along: 10,
            weights: fit.weights,
            point: sweep(
              [-1, 0, 1].map((share) =>
                body.torso.facing(
                  (x + share * 0.045 * tilt) * s,
                  (y + share * 0.05) * s,
                  0.009 * s,
                ),
              ),
              [0.001 * s, 0.0105 * s, 0.001 * s],
              { flat: 0.5 },
            ),
          }),
        ),
        surface({
          name: "tail",
          bone: "hips",
          tint: pelt,
          finish: "curls",
          across: 14,
          along: 16,
          point: sweep(
            [
              [0, -0.02, -0.09],
              [0.03, -0.07, -0.19],
              [0.07, -0.19, -0.24],
              [0.09, -0.34, -0.22],
            ].map(
              ([x = 0, y = 0, z = 0]) =>
                [hips[0] + x * s, hips[1] + y * s, hips[2] + z * s] as Vec3,
            ),
            [0.02, 0.043, 0.05, 0.002].map((width) => width * s),
          ),
        }),
      ];
    }),
  },
  witch: {
    avatar: {
      ...base,
      presentation: "female",
      bodyShape: "slim",
      face: "long",
      hairstyle: "long",
      skinTone: "#9acd8a",
      outfit: {
        style: "dress",
        primaryColour: "#2b2b2b",
        secondaryColour: "#5b4b8a",
      },
    },
    // A tall crooked hat, a hooked nose with a wart, a cape and a broomstick.
    dress: dressed((shapes, fit) => {
      const { avatar, rig, s, head, body } = fit;
      const purple: Tint = { swatch: "#5b4b8a" };
      const wood: Tint = { swatch: "#8b5a2b" };
      const straw: Tint = { swatch: "#c9a45c" };
      const end = -0.62;
      return [
        ...underHat(shapes, avatar, rig),
        ...witchHat(fit, { swatch: "#2b2b2b" }, purple, true),
        surface({
          name: "hooked nose",
          bone: "head",
          tint: "skin",
          finish: "skin",
          across: 10,
          along: 12,
          point: sweep(
            [
              head.on(0, 0.012, -0.004),
              head.on(0, -0.008, 0.007),
              head.on(0, -0.024, 0.0165),
              head.on(0, -0.041, 0.0195),
            ],
            [0.0075, 0.0095, 0.0098, 0.0035].map((width) => width * s),
            { flat: 0.95 },
          ),
        }),
        onFace(
          fit,
          "wart",
          { swatch: "#6b8f5a" },
          [0.0078, -0.021, 0.0165],
          [0.0036, 0.0036, 0.0036],
          "skin",
        ),
        ...cape(fit, { swatch: "#2b2b2b" }, purple, { hem: 0.42 }),
        // Striped stockings.
        ...bothSides((sign, side) =>
          Array.from({ length: 5 }, (_, index) =>
            ribbon(
              `${side} stocking stripe ${String(index + 1)}`,
              limbBones[side].Shin,
              purple,
              body.leg(side, sign),
              (v) => [angleAt(v), (0.1 + index * 0.075) * s],
              0.036 * s,
              0.0025 * s,
              { weights: legWeights(rig, side), along: 18 },
            ),
          ),
        ).flat(),
        pole(fit, "broomstick", wood, end, 0.52, 0.0115, "denim"),
        // Straw, bound at the neck and spreading to its ends.
        surface({
          name: "broom bristles",
          bone: "rightHand",
          tint: straw,
          finish: "hair",
          across: 44,
          along: 10,
          point: (u, v) => {
            const angle = angleAt(u);
            const strand = Math.abs(Math.sin(angle * 11));
            const wide =
              (mix(0.017, 0.074, smoothstep(0, 0.8, v)) + 0.007 * strand * v) *
              (v > 0.999 ? 0.4 : 1);
            const long =
              0.25 * (v > 0.999 ? 0.94 : v) + 0.03 * noise(angle * 9, 2) * v;
            return inHand(rig, [
              grip + Math.sin(angle) * wide,
              end + 0.04 - long,
              0.012 + Math.cos(angle) * wide * 0.72,
            ]);
          },
          shade: (_point, u, v) =>
            mix(
              1,
              mix(0.68, 1.06, Math.abs(Math.sin(angleAt(u) * 11))),
              smoothstep(0, 0.3, v),
            ),
        }),
        ...[0.02, -0.005].map((y, index) =>
          surface({
            name: `broom binding ${String(index + 1)}`,
            bone: "rightHand",
            tint: { swatch: "#8c2f39" },
            finish: "knit",
            across: 6,
            along: 14,
            point: sweep(
              ringOf(10, (angle) =>
                inHand(rig, [
                  grip + Math.sin(angle) * (0.018 + index * 0.0045),
                  end + y,
                  0.012 + Math.cos(angle) * (0.017 + index * 0.003),
                ]),
              ),
              [0.0045 * s],
              { loop: true, facing: [0, 1, 0] },
            ),
          }),
        ),
      ];
    }),
  },
  mummy: {
    avatar: {
      ...base,
      hairstyle: "bald",
      skinTone: "#d8cfb4",
      outfit: {
        style: "turtleneck",
        primaryColour: "#cfc5a8",
        secondaryColour: "#cfc5a8",
      },
    },
    // Wound in bandages head to foot, a dark slit for the eyes, ends loose.
    dress: dressed((shapes, fit) => {
      const { s, rig, body, head, weights } = fit;
      const [cx, cy, cz] = head.centre;
      const tints: Tint[] = [{ swatch: "#ece4cc" }, { swatch: "#e0d6ba" }];
      /** Bandage wound down a body, each turn a little askew. */
      const wound = (
        name: string,
        bone: BoneName,
        on: Parameters<typeof ribbon>[3],
        [top, low]: readonly [number, number],
        turns: number,
        width: number,
        lift: number,
        bound?: typeof weights,
      ) =>
        Array.from({ length: turns }, (_, index) => {
          const y = mix(top, low, (index + 0.5) / turns);
          const tilt = 0.32 * width * (index % 2 === 0 ? 1 : -1.3);
          return ribbon(
            `${name} bandage ${String(index + 1)}`,
            bone,
            tints[index % 2] ?? white,
            on,
            (v) => [angleAt(v), y + Math.sin(angleAt(v) + index * 1.9) * tilt],
            width,
            lift + (index % 3) * 0.0016 * s,
            {
              along: 22,
              ...(bound === undefined ? {} : { weights: bound }),
            },
          );
        });
      const loose = (name: string, bone: BoneName, points: readonly Vec3[]) =>
        surface({
          name,
          bone,
          tint: tints[0] ?? white,
          finish: "fabric",
          across: 6,
          along: 12,
          point: sweep(points, [0.014 * s, 0.015 * s, 0.012 * s], {
            flat: 0.16,
            facing: [0.4, 0, 1],
          }),
        });
      const hand = rig.joints.leftHand;
      return [
        ...without(
          shapes,
          /(lip|mouth|brow|belt|lace|shoe stripe|(left|right) ear$|nostril)/,
        ),
        onFace(
          fit,
          "eye slit",
          black,
          [0, 0.0085, -0.0125],
          [0.062, 0.0165, 0.016],
          "fabric",
        ),
        ...wound(
          "chest",
          "chest",
          body.torso,
          [1.37 * s, 0.9 * s],
          9,
          0.066 * s,
          0.0125 * s,
          weights,
        ),
        ...bothSides((sign, side) => [
          ...wound(
            `${side} arm`,
            limbBones[side].UpperArm,
            body.arm(side, sign),
            [1.32 * s, 0.8 * s],
            9,
            0.07 * s,
            0.0125 * s,
            armWeights(rig, side),
          ),
          ...wound(
            `${side} leg`,
            limbBones[side].Thigh,
            stackOf(
              [0.05, 0.2, 0.42, 0.5, 0.6, 0.72, 0.86, 0.9].map((y) => {
                const section = body.leg(side, sign).section(y * s);
                const wide = (half: number) =>
                  Math.max(half, 0.054 * s) + 0.004 * s;
                return {
                  ...section,
                  width: wide(section.width),
                  front: wide(section.front) + (y < 0.1 ? 0.01 * s : 0),
                  back: wide(section.back),
                };
              }),
            ),
            [0.86 * s, 0.075 * s],
            11,
            0.084 * s,
            0.0085 * s,
            legWeights(rig, side),
          ),
        ]).flat(),
        ...wound(
          "brow",
          "head",
          head.skull,
          [cy + 0.126 * s, cy + 0.041 * s],
          5,
          0.032 * s,
          0.0065 * s,
        ),
        ...wound(
          "jaw",
          "head",
          head.skull,
          [cy - 0.026 * s, cy - 0.118 * s],
          4,
          0.034 * s,
          0.0115 * s,
        ),
        loose("loose end", "leftForearm", [
          [hand[0] + 0.03 * s, hand[1] + 0.06 * s, hand[2]],
          [hand[0] + 0.05 * s, hand[1] - 0.03 * s, hand[2] + 0.02 * s],
          [hand[0] + 0.045 * s, hand[1] - 0.15 * s, hand[2] - 0.01 * s],
        ]),
        loose("loose end behind", "head", [
          head.skull.point(2.5, cy - 0.02 * s, 0.014 * s),
          [cx + 0.09 * s, cy - 0.1 * s, cz - 0.15 * s],
          [cx + 0.1 * s, cy - 0.22 * s, cz - 0.17 * s],
        ]),
      ];
    }),
  },
  zombie: {
    avatar: {
      ...base,
      face: "square",
      hairstyle: "short",
      hairColour: "#3a3a2a",
      skinTone: "#8fa37a",
      outfit: {
        style: "shirt",
        primaryColour: "#6b7c8f",
        secondaryColour: "#4a4f3a",
      },
    },
    // Grey-green and rotting: clouded, sunken eyes, a gash and a bloodied shirt.
    dress: dressed((shapes, fit) => {
      const { s, head, body, weights } = fit;
      const bruise: Tint = { blend: "skin", towards: "#3a2a3a", amount: 0.55 };
      const [, cy] = head.centre;
      const stain = (
        name: string,
        x: number,
        y: number,
        wide: number,
        high: number,
      ) =>
        blot(
          name,
          "chest",
          blood,
          body.torso,
          [x * s, y * s],
          [wide * s, high * s],
          0.0105 * s,
          { rough: 0.55, weights },
        );
      return [
        ...change(
          change(
            change(
              without(shapes, /(pupil|chest pocket)/),
              /(left|right) eye$/,
              { tint: { swatch: "#c9cdb0" } },
            ),
            /(upper|lower) lid/,
            { tint: bruise },
          ),
          /lip/,
          { tint: { blend: "skin", towards: "#3a2a2a", amount: 0.5 } },
        ),
        ...bothSides((sign, side) => [
          line(
            fit,
            `${side} eye hollow`,
            bruise,
            [
              [sign * 0.016, -0.009],
              [sign * 0.034, -0.0175],
              [sign * 0.053, -0.008],
            ],
            [0.002, 0.0062, 0.002],
            -0.001,
          ),
          line(
            fit,
            `${side} cheek hollow`,
            bruise,
            [
              [sign * 0.052, -0.036],
              [sign * 0.058, -0.058],
              [sign * 0.05, -0.078],
            ],
            [0.001, 0.0065, 0.001],
            -0.0012,
          ),
        ]).flat(),
        line(
          fit,
          "gash",
          { swatch: "#4a0f0f" },
          [
            [0.02, 0.083],
            [0.038, 0.066],
            [0.056, 0.057],
          ],
          [0.0008, 0.0055, 0.0008],
          0.0005,
        ),
        ...[0, 1, 2].map((index) =>
          line(
            fit,
            `gash stitch ${String(index + 1)}`,
            black,
            [
              [0.023 + index * 0.012, 0.0645 - index * 0.0035],
              [0.031 + index * 0.012, 0.0805 - index * 0.0035],
            ],
            [0.0009],
            0.0035,
          ),
        ),
        line(
          fit,
          "blood at the mouth",
          blood,
          [
            [0.012, -0.068],
            [0.0145, -0.085],
            [0.013, -0.104],
          ],
          [0.0042, 0.003, 0.0014],
          0.0022,
          "leather",
        ),
        blot(
          "rot",
          "head",
          { swatch: "#5f6b45" },
          head.face,
          [-0.052 * s, cy - 0.052 * s],
          [0.017 * s, 0.021 * s],
          0.001 * s,
          { rough: 0.5, finish: "skin" },
        ),
        stain("bloodstain", 0.045, 1.15, 0.052, 0.066),
        stain("bloodstain below", 0.02, 1.075, 0.024, 0.036),
        stain("bloodstain above", -0.07, 1.25, 0.026, 0.022),
      ];
    }),
  },
  monster: {
    avatar: {
      ...base,
      bodyShape: "broad",
      face: "square",
      hairstyle: "crop",
      skinTone: "#7fa86b",
      outfit: {
        style: "blazer",
        primaryColour: "#2b2b2b",
        secondaryColour: "#4a4f3a",
      },
    },
    // A flat-topped head with a heavy brow, bolts through the neck, stitches.
    dress: dressed((shapes, fit) => {
      const { s, head, rig } = fit;
      const [cx, cy, cz] = head.centre;
      const [rx, ry, rz] = head.radii;
      const neck = rig.joints.neck;
      const block = stackOf(
        [
          {
            y: cy + ry * 0.36,
            width: rx * 1.0,
            front: rz * 0.99,
            back: rz * 1.0,
            square: 2.4,
          },
          {
            y: cy + ry * 0.62,
            width: rx * 1.0,
            front: rz * 0.98,
            back: rz * 1.0,
            square: 3.4,
          },
          {
            y: cy + ry * 0.95,
            width: rx * 0.99,
            front: rz * 0.95,
            back: rz * 0.98,
            square: 4,
          },
          {
            y: cy + ry * 1.05,
            width: rx * 0.9,
            front: rz * 0.86,
            back: rz * 0.9,
            square: 4,
          },
        ].map((section) => ({ ...section, x: cx, z: cz })),
      );
      const jag = (angle: number) => {
        const across =
          Math.abs((((((angle * 8) / Math.PI) % 1) + 1) % 1) - 0.5) * 2;
        return (
          cy +
          ry *
            (mix(0.72, 0.6, across) -
              0.75 * smoothstep(1.1, 1.9, Math.abs(angle)))
        );
      };
      const hair = stackOf(
        [0.05, 0.36, 0.62, 0.95, 1.08, 1.12].map((up) => {
          const section =
            up < 0.36
              ? head.skull.section(cy + up * ry)
              : block.section(cy + Math.min(up, 1.05) * ry);
          const close = up > 1.1 ? 0.02 : 1;
          return {
            ...section,
            y: cy + up * ry,
            width: section.width * close,
            front: section.front * close,
            back: section.back * close,
          };
        }),
      );
      const stitches = (
        name: string,
        points: readonly (readonly [number, number])[],
      ) => [
        line(fit, name, { swatch: "#2f4a26" }, points, [0.0016], 0.0008),
        ...points.slice(1, -1).map(([x, y], index) =>
          line(
            fit,
            `${name} stitch ${String(index + 1)}`,
            black,
            [
              [x - 0.003, y - 0.0065],
              [x + 0.003, y + 0.0065],
            ],
            [0.0012],
            0.002,
          ),
        ),
      ];
      return [
        ...without(shapes, /(^hair$|brow)/),
        surface({
          name: "square forehead",
          bone: "head",
          tint: "skin",
          finish: "skin",
          across: 44,
          along: 10,
          point: shell(block, {
            top: () => cy + ry * 1.05,
            bottom: () => cy + ry * 0.36,
            lift: 0.0005 * s,
            thick: 0.004 * s,
          }),
        }),
        surface({
          name: "flat top",
          bone: "head",
          tint: "hair",
          finish: "hair",
          across: 64,
          along: 14,
          point: shell(hair, {
            top: () => cy + ry * 1.12,
            bottom: jag,
            lift: 0.0065 * s,
            thick: 0.006 * s,
          }),
          shade: (_point, u) =>
            mix(0.78, 1.05, Math.abs(Math.sin(angleAt(u) * 16))),
        }),
        line(
          fit,
          "heavy brow",
          "skin",
          [
            [-0.066, 0.031],
            [-0.036, 0.0365],
            [0, 0.031],
            [0.036, 0.0365],
            [0.066, 0.031],
          ],
          [0.004, 0.0105, 0.0085, 0.0105, 0.004],
          -0.001,
        ),
        ...bothSides((sign, side) => [
          surface({
            name: `${side} neck bolt`,
            bone: "neck",
            tint: "metal-light",
            finish: "metal",
            across: 12,
            along: 12,
            point: (u, v) => {
              const profile = [
                [0.009, 0.045],
                [0.009, 0.072],
                [0.0185, 0.072],
                [0.0185, 0.0845],
                [0.0125, 0.0845],
                [0.0125, 0.0925],
                [0, 0.0925],
              ] as const;
              const place = v * (profile.length - 1);
              const index = Math.min(Math.floor(place), profile.length - 2);
              const [from = [0, 0], to = [0, 0]] = profile.slice(
                index,
                index + 2,
              );
              const radius = mix(from[0], to[0], place - index) * s;
              return [
                neck[0] + sign * mix(from[1], to[1], place - index) * s,
                neck[1] + 0.045 * s + Math.cos(angleAt(u)) * radius,
                neck[2] + Math.sin(angleAt(u)) * radius,
              ];
            },
          }),
        ]).flat(),
        ...stitches("scar", [
          [-0.058, 0.062],
          [-0.046, 0.056],
          [-0.034, 0.055],
          [-0.02, 0.052],
          [-0.008, 0.045],
        ]),
        ...stitches("cheek scar", [
          [0.066, -0.02],
          [0.058, -0.031],
          [0.053, -0.043],
          [0.046, -0.055],
          [0.038, -0.063],
        ]),
      ];
    }),
  },
  "grim-reaper": {
    avatar: {
      ...base,
      bodyShape: "slim",
      face: "long",
      hairstyle: "bald",
      skinTone: "#e8e4da",
      outfit: {
        style: "sweater",
        primaryColour: "#141414",
        secondaryColour: "#141414",
      },
    },
    // A long, ragged black robe and a deep hood over a skull, and a scythe.
    dress: dressed((shapes, fit) => {
      const { s, rig, cut, body, head, weights } = fit;
      const robe: Tint = { swatch: "#1a1a1d" };
      const [cx, cy, cz] = head.centre;
      const gown = stackOf(
        [1.4, 1.366, 1.33, 1.28, 1.2, 1.1]
          .map((y) => {
            const section = body.torso.section(y * s);
            return {
              ...section,
              width: section.width + 0.016 * s,
              front: section.front + 0.018 * s,
              back: section.back + 0.016 * s,
            };
          })
          .concat(
            [
              { y: 0.8, width: 0.215, front: 0.165, back: 0.17 },
              { y: 0.4, width: 0.255, front: 0.21, back: 0.225 },
              { y: 0.03, width: 0.3, front: 0.265, back: 0.29 },
            ].map(({ y, width, front, back }) => ({
              y: y * s,
              width: width * s,
              front: front * s,
              back: back * s,
              x: 0,
              z: 0,
              square: 2,
            })),
          ),
        ([x, y, z], angle) => {
          const fold =
            (Math.cos(angle * 11 + Math.sin(angle * 3)) * 0.055 +
              noise(Math.sin(angle) * 2, y * 4, Math.cos(angle) * 2) * 0.05) *
            smoothstep(1.15 * s, 0.2 * s, y);
          return [x * (1 + fold), y, z * (1 + fold)];
        },
      );
      const hood = (name: string, lift: number, inside: boolean) =>
        surface({
          name,
          bone: "head",
          tint: inside ? { swatch: "#0d0d0f" } : robe,
          finish: "fabric",
          across: 34,
          along: 20,
          awayFrom: [cx, cy, cz - 0.02 * s],
          ...(inside ? { lining: true } : {}),
          weights: ([, y]) => {
            const up = smoothstep(1.36 * s, 1.46 * s, y);
            return [
              ["head", up],
              ["chest", 1 - up],
            ];
          },
          // From one side of its opening, round the back, to the other;
          // its peak falls forwards over the brow.
          point: (u, v) => {
            const open = mix(0.5, 0.86, Math.sin(Math.PI * clamp(v * 0.9)));
            const angle = mix(open, 2 * Math.PI - open, u);
            const turn = v * 2.2;
            const up =
              v < 0.72
                ? Math.cos(turn)
                : mix(Math.cos(0.72 * 2.2), -1.5, (v - 0.72) / 0.28);
            const round =
              v < 0.72
                ? Math.sin(Math.min(turn, Math.PI / 2))
                : 1 + (v - 0.72) * 0.9;
            const ahead = Math.max(Math.cos(angle), 0);
            const crease =
              0.004 *
              noise(Math.sin(angle) * 3, v * 6, Math.cos(angle) * 3) *
              s;
            return [
              cx + Math.sin(angle) * (0.127 * s + lift + crease) * round,
              cy + up * (0.158 * s + lift) + ahead * (1 - v) * 0.012 * s,
              cz -
                0.012 * s +
                Math.cos(angle) *
                  ((Math.cos(angle) > 0
                    ? 0.142 + 0.075 * Math.cos(angle)
                    : 0.142) *
                    s +
                    lift +
                    crease) *
                  round,
            ];
          },
        });
      const top = 0.86;
      return [
        ...without(
          shapes,
          new RegExp(
            `${features.source}|(left|right) ear$|shoe|sole|lace|pelvis|trouser|cuff`,
          ),
        ),
        ...skullFace(fit, "skin"),
        ...bothSides((sign, side) => [
          ball(
            `${side} eye glow`,
            "head",
            { swatch: "#d9534f" },
            head.on(sign * 0.0345, 0.008, 0.0035),
            0.0045 * s,
            "plastic",
          ),
          // Wide sleeves, ragged at the wrist.
          surface({
            name: `${side} robe sleeve`,
            bone: limbBones[side].UpperArm,
            tint: robe,
            finish: "fabric",
            across: 26,
            along: 16,
            weights: armWeights(rig, side),
            point: (u, v, _across, along) => {
              const angle = angleAt(u);
              const end = (0.79 + 0.014 * Math.cos(angle * 7)) * s;
              const row = Math.round(v * along);
              const y = mix(1.335 * s, end, clamp(row / (along - 1)));
              const wide = 0.014 + 0.036 * smoothstep(1.15 * s, 0.8 * s, y);
              return body
                .arm(side, sign)
                .point(angle, y, (row === along ? wide - 0.012 : wide) * s);
            },
          }),
        ]).flat(),
        surface({
          name: "robe",
          bone: "spine",
          tint: robe,
          finish: "fabric",
          across: 66,
          along: 28,
          weights,
          point: shell(gown, {
            top: () => 1.395 * s,
            bottom: (angle) =>
              (0.045 +
                0.03 * noise(angle * 6, 4) +
                0.012 * Math.cos(angle * 17)) *
              s,
            thick: 0.008 * s,
          }),
          shade: ([, y], u) =>
            mix(
              1,
              0.75 +
                0.25 * Math.cos(angleAt(u) * 11 + Math.sin(angleAt(u) * 3)),
              smoothstep(1.15 * s, 0.5 * s, y),
            ) * 1.15,
        }),
        hood("hood", 0.004 * s, false),
        hood("hood lining", 0, true),
        surface({
          name: "rope belt",
          bone: "spine",
          tint: { swatch: "#8b7a55" },
          finish: "knit",
          across: 7,
          along: 34,
          weights,
          point: sweep(
            ringOf(22, (angle) =>
              gown.point(
                angle,
                (1.03 - 0.012 * Math.cos(angle)) * s,
                0.004 * s,
              ),
            ),
            [0.0095 * s],
            { loop: true, facing: [0, 1, 0] },
          ),
        }),
        surface({
          name: "rope end",
          bone: "hips",
          tint: { swatch: "#8b7a55" },
          finish: "knit",
          across: 7,
          along: 12,
          weights,
          point: sweep(
            [1.02, 0.9, 0.76].map((y, index) =>
              gown.facing((0.03 + index * 0.012) * s, y * s, 0.012 * s),
            ),
            [0.008 * s, 0.008 * s, 0.0125 * s],
          ),
        }),
        cut.neckBand({ tint: robe, finish: "fabric" }, () => 1.375 * s, 0.022),
        pole(
          fit,
          "scythe handle",
          { swatch: "#5a3a1f" },
          -0.72,
          top,
          0.0125,
          "denim",
        ),
        // The blade: a crescent, thick at its back and keen at its edge.
        surface({
          name: "scythe blade",
          bone: "rightHand",
          tint: silver,
          finish: "leather",
          across: 8,
          along: 26,
          point: (u, v) => {
            const angle = angleAt(u);
            const along = v * 0.46;
            const wide = 0.034 * Math.sin(Math.PI * mix(0.2, 1, v)) ** 0.8;
            const drop = -0.02 - 0.16 * v ** 2.1;
            return inHand(rig, [
              grip +
                Math.sin(angle) *
                  mix(0.0045, 0.001, v) *
                  (Math.cos(angle) > 0 ? 1 : 0.25),
              top - 0.035 + drop + Math.cos(angle) * wide,
              0.012 + along,
            ]);
          },
        }),
        surface({
          name: "scythe collar",
          bone: "rightHand",
          tint: "metal-dark",
          finish: "metal",
          across: 10,
          along: 6,
          point: sweep(
            [
              inHand(rig, [grip, top - 0.09, 0.012]),
              inHand(rig, [grip, top + 0.004, 0.012]),
            ],
            [0.018 * s],
          ),
        }),
      ];
    }),
  },
  "easter-bunny": {
    avatar: {
      ...base,
      presentation: "androgynous",
      bodyShape: "curvy",
      face: "round",
      hairstyle: "bald",
      skinTone: "#f7f5f0",
      outfit: {
        style: "overalls",
        primaryColour: "#f4a6b7",
        secondaryColour: "#81b29a",
      },
    },
    // Long ears, one folded over, round cheeks, whiskers, buck teeth and a
    // fluffy tail.
    dress: dressed((shapes, fit) => {
      const { s, head, rig } = fit;
      const pink: Tint = { swatch: "#f4a6b7" };
      const [cx, cy, cz] = head.centre;
      const at = (x: number, y: number, z: number): Vec3 => [
        cx + x * s,
        cy + y * s,
        cz + z * s,
      ];
      const hips = rig.joints.hips;
      return [
        ...change(
          without(shapes, /(lip|mouth|brow|nostril|(left|right) ear$)/),
          /^(head|neck|(left|right) (hand|thumb|finger.*|bare arm|upper lid|lower lid))$/,
          { finish: "curls" },
        ),
        ...bothSides((sign, side) => {
          const path: Vec3[] =
            sign === 1
              ? [
                  at(0.04, 0.112, -0.01),
                  at(0.058, 0.2, -0.018),
                  at(0.074, 0.29, -0.012),
                  at(0.1, 0.325, 0.022),
                  at(0.125, 0.285, 0.056),
                ]
              : [
                  at(-0.04, 0.112, -0.01),
                  at(-0.056, 0.2, -0.018),
                  at(-0.068, 0.29, -0.024),
                  at(-0.074, 0.355, -0.026),
                  at(-0.075, 0.4, -0.022),
                ];
          const widths = [0.021, 0.035, 0.038, 0.029, 0.004];
          return [
            surface({
              name: `${side} long ear`,
              bone: "head",
              tint: "skin",
              finish: "curls",
              across: 12,
              along: 20,
              point: sweep(
                path,
                widths.map((width) => width * s),
                { flat: 0.42 },
              ),
            }),
            surface({
              name: `${side} long ear inside`,
              bone: "head",
              tint: pink,
              finish: "skin",
              across: 9,
              along: 18,
              point: sweep(
                inFront(path, 0.0125 * s),
                widths.map((width) => width * 0.62 * s),
                { flat: 0.3 },
              ),
            }),
            onFace(
              fit,
              `${side} cheek`,
              "skin",
              [sign * 0.0165, -0.053, 0.0005],
              [0.0215, 0.0185, 0.0165],
              "curls",
            ),
            ...[0, 1, 2].map((index) =>
              surface({
                name: `${side} whisker ${String(index + 1)}`,
                bone: "head",
                tint: { swatch: "#9e9e9e" },
                finish: "plastic",
                across: 4,
                along: 7,
                until: 1,
                point: sweep(
                  [
                    head.on(sign * 0.026, -0.049 - index * 0.006, 0.013),
                    head.on(sign * 0.06, -0.043 - index * 0.012, 0.024),
                    at(sign * 0.118, -0.034 - index * 0.022, 0.1),
                  ],
                  [0.0011 * s, 0.0009 * s, 0.0003 * s],
                ),
              }),
            ),
          ];
        }).flat(),
        onFace(
          fit,
          "nose",
          pink,
          [0, -0.034, 0.0045],
          [0.0125, 0.0085, 0.0085],
          "leather",
        ),
        ...bothSides((sign, side) =>
          onFace(
            fit,
            `${side} tooth`,
            white,
            [sign * 0.0052, -0.0765, 0.0075],
            [0.005, 0.0105, 0.0035],
            "plastic",
          ),
        ),
        ball(
          "tail",
          "hips",
          white,
          [hips[0], hips[1] - 0.02 * s, hips[2] - 0.165 * s],
          0.062 * s,
        ),
      ];
    }),
  },
  "drunk-man": {
    avatar: {
      ...base,
      face: "round",
      hairstyle: "short",
      hairColour: "#4a3021",
      facialHair: "stubble",
      outfit: {
        style: "shirt",
        primaryColour: "#f2f2f2",
        secondaryColour: "#1c1c1c",
      },
    },
    // A party hat askew, a loosened tie, a red nose and a glass.
    dress: dressed((shapes, fit) => {
      const { s, cut, body } = fit;
      const on = body.torso;
      return [
        ...without(shapes, /chest pocket/),
        ...partyHat(fit, { swatch: "#2e6fd8" }, 0.035),
        cut.trim(
          "loose tie",
          { tint: red, finish: "fabric" },
          [
            { y: 1.3, left: -0.004, right: 0.018 },
            { y: 1.2, left: 0.002, right: 0.044 },
            { y: 1.08, left: 0.014, right: 0.066 },
            { y: 1.045, left: 0.044, right: 0.05 },
          ],
          0.0125,
          { on, along: 12 },
        ),
        surface({
          name: "loose tie knot",
          bone: "chest",
          tint: red,
          finish: "fabric",
          across: 9,
          along: 8,
          point: sweep(
            [
              on.facing(0.003 * s, 1.318 * s, 0.017 * s),
              on.facing(0.008 * s, 1.282 * s, 0.017 * s),
            ],
            [0.0165 * s, 0.0125 * s],
            { flat: 0.65 },
          ),
          shade: () => 0.9,
        }),
        ...bothSides((sign, side) =>
          surface({
            name: `${side} loose tie loop`,
            bone: "chest",
            tint: red,
            finish: "fabric",
            across: 6,
            along: 10,
            point: sweep(
              [
                on.facing(0.004 * s, 1.312 * s, 0.014 * s),
                on.facing(sign * 0.034 * s, 1.345 * s, 0.013 * s),
                cut.collarAt(sign * 1.0, 0.018, 0.006),
              ],
              [0.0075 * s],
              { flat: 0.4 },
            ),
          }),
        ),
        ball(
          "red nose",
          "head",
          { blend: "skin", towards: "#d9534f", amount: 0.75 },
          fit.head.on(0, -0.031, -0.0015),
          0.0145 * s,
          "skin",
        ),
        ...rosyCheeks(fit),
        ...glass(fit, false, { swatch: "#d98e04" }),
      ];
    }),
  },
  "drunk-woman": {
    avatar: {
      ...base,
      presentation: "female",
      bodyShape: "curvy",
      face: "heart",
      hairstyle: "long",
      hairColour: "#e3c16f",
      skinTone: "#f1c27d",
      accessories: ["earrings"],
      outfit: {
        style: "dress",
        primaryColour: "#d4af37",
        secondaryColour: "#d64f8f",
      },
    },
    // A sparkly dress, a sash, a tiara, rosy cheeks and a flute of fizz.
    dress: dressed((shapes, fit) => {
      const { avatar, rig, s, head, body, weights } = fit;
      const band = hatStack(fit, 0.012 * s);
      const [, cy] = head.centre;
      const over = hairRadii(avatar, rig, head);
      const along = (angle: number, up: number): Vec3 =>
        band.point(angle, cy + over[1] * 0.68 + up * s, 0.002 * s);
      return [
        ...change(shapes, /(bodice|skirt)/, { finish: "leather" }),
        surface({
          name: "tiara",
          bone: "head",
          tint: silver,
          finish: "leather",
          across: 6,
          along: 26,
          point: sweep(
            Array.from({ length: 9 }, (_, index) =>
              along((index / 8 - 0.5) * 2.7, 0),
            ),
            [0.0042 * s],
          ),
        }),
        ...Array.from({ length: 7 }, (_, index) => {
          const angle = (index - 3) * 0.33;
          const tall = 0.042 - Math.abs(index - 3) * 0.0085;
          const foot = along(angle, 0);
          return [
            surface({
              name: `tiara point ${String(index + 1)}`,
              bone: "head",
              tint: silver,
              finish: "leather",
              across: 6,
              along: 7,
              point: sweep(
                [
                  foot,
                  [foot[0], foot[1] + tall * 0.55 * s, foot[2] + 0.002 * s],
                  [foot[0], foot[1] + tall * s, foot[2]],
                ],
                [0.0058 * s, 0.0036 * s, 0.0016 * s],
                { flat: 0.4 },
              ),
            }),
            ball(
              `tiara stone ${String(index + 1)}`,
              "head",
              { swatch: "#d64f8f" },
              [foot[0], foot[1] + tall * s, foot[2]],
              0.0052 * s,
              "leather",
            ),
          ];
        }).flat(),
        // A sash from the shoulder to the hip.
        surface({
          name: "sash",
          bone: "chest",
          tint: { swatch: "#d64f8f" },
          finish: "fabric",
          across: 8,
          along: 30,
          weights,
          awayFrom: [0, 1.15 * s, 0],
          point: (u, v, across) => {
            const column = Math.round(u * across);
            const y = mix(1.362, 1.0, v) * s;
            const x = mix(-0.098, 0.125, v) * s + (u - 0.5) * 0.05 * s;
            return body.torso.facing(
              x,
              y + (u - 0.5) * 0.03 * s,
              (column === 0 || column === across ? 0.003 : 0.0125) * s,
            );
          },
        }),
        ...Array.from({ length: 13 }, (_, index) => {
          const angle = (index / 12 - 0.5) * 2.4;
          return ball(
            `necklace bead ${String(index + 1)}`,
            "chest",
            "paper",
            body.torso.point(
              angle,
              (1.372 - 0.035 * Math.cos(angle) ** 2) * s,
              0.006 * s,
            ),
            0.0062 * s,
            "leather",
          );
        }),
        ...rosyCheeks(fit),
        ...glass(fit, true, { swatch: "#f3e5ab" }),
      ];
    }),
  },
};

/** A path moved off its own front: forwards where it climbs, down where it folds over. */
const inFront = (path: readonly Vec3[], by: number): Vec3[] =>
  path.map(([x, y, z], index) => {
    const [before, after] = [
      path[Math.max(index - 1, 0)] ?? [x, y, z],
      path[Math.min(index + 1, path.length - 1)] ?? [x, y, z],
    ];
    const [up, ahead] = [after[1] - before[1], after[2] - before[2]];
    const long = Math.hypot(up, ahead) || 1;
    return [x, y - (ahead / long) * by, z + (up / long) * by];
  });

/** One curled shoe, a bell on its toe. */
function curledShoe(
  rig: Rig,
  side: "left" | "right",
  tint: Tint,
): AvatarShape[] {
  const s = rig.scale;
  const bone = limbBones[side].Foot;
  const [x, , z] = rig.joints[bone];
  const at = (y: number, ahead: number): Vec3 => [x, y * s, z + ahead * s];
  const tip = at(0.09, 0.185);
  return [
    surface({
      name: `${side} curled shoe`,
      bone,
      tint,
      finish: "fabric",
      across: 18,
      along: 22,
      point: (u, v) => {
        const [px, py, pz] = sweep(
          [
            at(0.05, -0.075),
            at(0.047, -0.02),
            at(0.042, 0.05),
            at(0.033, 0.12),
            at(0.042, 0.175),
            at(0.07, 0.198),
            tip,
          ],
          [0.03, 0.048, 0.046, 0.033, 0.017, 0.011, 0.005].map(
            (width) => width * s,
          ),
          { facing: [0, 1, 0], flat: 0.92 },
        )(u, v, 18, 22);
        // Its sole is flat on the floor.
        return [px, Math.max(py, 0.002 * s), pz];
      },
    }),
    surface({
      name: `${side} shoe cuff`,
      bone,
      tint: red,
      finish: "fabric",
      across: 8,
      along: 18,
      point: sweep(
        ringOf(12, (angle) => [
          x + Math.sin(angle) * 0.052 * s,
          (0.093 + 0.004 * Math.cos(angle * 6)) * s,
          z - 0.006 * s + Math.cos(angle) * 0.054 * s,
        ]),
        [0.0115 * s],
        { loop: true, facing: [0, 1, 0] },
      ),
    }),
    ball(`${side} shoe bell`, bone, gold, tip, 0.0125 * s, "metal"),
  ];
}

/** The bones of a body, laid over it. */
function bones({ s, rig, body, weights }: Fitting): AvatarShape[] {
  const ivory: Tint = { swatch: "#efe9da" };
  const { torso } = body;
  const bone = (
    name: string,
    on: BoneName,
    points: readonly Vec3[],
    widths: readonly number[],
    bound?: typeof weights,
    flat = 0.6,
  ) =>
    surface({
      name,
      bone: on,
      tint: ivory,
      finish: "plastic",
      across: 8,
      along: Math.max(8, points.length * 3),
      ...(bound === undefined ? {} : { weights: bound }),
      point: sweep(
        points,
        widths.map((width) => width * s),
        { flat },
      ),
    });
  /** A long bone, knobbed at both ends. */
  const long = [0.0145, 0.0165, 0.0095, 0.0085, 0.0095, 0.0165, 0.0145];
  const shaft = (from: Vec3, to: Vec3): Vec3[] =>
    [0, 0.08, 0.22, 0.5, 0.78, 0.92, 1].map((share) => [
      mix(from[0], to[0], share),
      mix(from[1], to[1], share),
      mix(from[2], to[2], share),
    ]);
  const lift = 0.013 * s;
  return [
    bone(
      "breastbone",
      "chest",
      [1.315, 1.25, 1.16].map((y) => torso.facing(0, y * s, lift)),
      [0.013, 0.0105, 0.006],
      weights,
    ),
    ...bothSides((sign, side) => [
      bone(
        `${side} collarbone`,
        "chest",
        [
          torso.facing(sign * 0.014 * s, 1.318 * s, lift),
          torso.facing(sign * 0.07 * s, 1.337 * s, lift),
          torso.facing(sign * 0.13 * s, 1.334 * s, lift),
        ],
        [0.0085, 0.0065, 0.0085],
        weights,
      ),
      ...[1.283, 1.245, 1.207, 1.169, 1.133, 1.1].map((y, index) => {
        const reach = [0.94, 1.1, 1.2, 1.24, 1.22, 1.1][index] ?? 1.1;
        return bone(
          `${side} rib ${String(index + 1)}`,
          "chest",
          [index < 4 ? 0.08 : 0.34, 0.5, 0.95, 1.45, 2.1, 2.9].map(
            (angle, step) =>
              torso.point(
                sign * Math.min(angle * reach, 3.05),
                (y - 0.014 * Math.sin(step * 0.62) + step * 0.004) * s,
                lift,
              ),
          ),
          [0.0052, 0.0075, 0.0078, 0.0075, 0.0068, 0.0055],
          weights,
        );
      }),
      // The pelvis: a wing each side, down to the seat.
      bone(
        `${side} hip bone`,
        "hips",
        [
          torso.facing(sign * 0.012 * s, 0.93 * s, 0.018 * s),
          torso.facing(sign * 0.06 * s, 0.975 * s, 0.018 * s),
          torso.facing(sign * 0.108 * s, 0.965 * s, 0.018 * s),
          torso.facing(sign * 0.086 * s, 0.905 * s, 0.018 * s),
          torso.facing(sign * 0.024 * s, 0.862 * s, 0.018 * s),
        ],
        [0.014, 0.0195, 0.0185, 0.0145, 0.009],
      ),
      ...(() => {
        const arm = body.arm(side, sign);
        const leg = body.leg(side, sign);
        const bound = armWeights(rig, side);
        const under = legWeights(rig, side);
        const front = (on: typeof arm, y: number, across = 0, out = 0.012) =>
          on.facing(on.section(y * s).x + across * s, y * s, out * s);
        return [
          bone(
            `${side} upper arm bone`,
            limbBones[side].UpperArm,
            shaft(front(arm, 1.3), front(arm, 1.075)),
            long,
            bound,
          ),
          bone(
            `${side} forearm bone`,
            limbBones[side].Forearm,
            shaft(front(arm, 1.03, 0.011), front(arm, 0.83, 0.008)),
            long.map((width) => width * 0.66),
            bound,
          ),
          bone(
            `${side} forearm bone beside`,
            limbBones[side].Forearm,
            shaft(front(arm, 1.03, -0.011), front(arm, 0.83, -0.008)),
            long.map((width) => width * 0.6),
            bound,
          ),
          bone(
            `${side} thigh bone`,
            limbBones[side].Thigh,
            shaft(front(leg, 0.845, 0, 0.012), front(leg, 0.525, 0, 0.021)),
            long.map((width) => width * 1.3),
            under,
          ),
          ball(
            `${side} kneecap`,
            limbBones[side].Shin,
            ivory,
            front(leg, 0.482, 0, 0.019),
            0.0205 * s,
            "plastic",
            under,
          ),
          bone(
            `${side} shin bone`,
            limbBones[side].Shin,
            shaft(
              front(leg, 0.44, -sign * 0.006, 0.018),
              front(leg, 0.125, -sign * 0.004, 0.036),
            ),
            long.map((width) => width * 1.05),
            under,
          ),
          bone(
            `${side} calf bone`,
            limbBones[side].Shin,
            shaft(
              front(leg, 0.425, sign * 0.022, 0.018),
              front(leg, 0.13, sign * 0.018, 0.036),
            ),
            long.map((width) => width * 0.55),
            under,
          ),
        ];
      })(),
    ]).flat(),
    // The spine shows below the ribs.
    ...[1.08, 1.05, 1.02, 0.99, 0.96].map((y, index) =>
      part({
        name: `vertebra ${String(index + 1)}`,
        kind: "ellipsoid",
        bone: "spine",
        weights,
        tint: ivory,
        finish: "plastic",
        at: torso.facing(0, y * s, 0.0135 * s),
        radii: [0.019 * s, 0.0115 * s, 0.0085 * s],
      }),
    ),
  ];
}

/** A tall, crooked witch's hat with a band and a buckle. */
function witchHat(
  fit: Fitting,
  tint: Tint,
  band: Tint,
  crooked: boolean,
): AvatarShape[] {
  const { s } = fit;
  const hat = pointedHat(fit, {
    name: "witch hat",
    tint,
    tall: crooked ? 0.37 : 0.31,
    fall: crooked ? [0.06 * s, -0.02 * s, -0.12 * s] : [0.02 * s, 0, -0.06 * s],
    soft: 0.13,
    sits: 0.44,
  });
  const buckle = hat.rim(0, 0.005 * s, 0.02 * s);
  return [
    hat.shape,
    brim(
      fit,
      "witch hat brim",
      tint,
      hat.rim,
      0.092,
      (angle) => 0.012 * Math.cos(angle * 2 + 0.6) - 0.009,
    ),
    surface({
      name: "witch hat band",
      bone: "head",
      tint: band,
      finish: "fabric",
      across: 7,
      along: 28,
      point: sweep(
        ringOf(20, (angle) => hat.rim(angle, -0.007 * s, 0.017 * s)),
        [0.0145 * s],
        { loop: true, facing: [0, 1, 0] },
      ),
    }),
    surface({
      name: "witch hat buckle",
      bone: "head",
      tint: gold,
      finish: "metal",
      across: 6,
      along: 16,
      point: sweep(
        [
          [-1, 1],
          [0, 1.08],
          [1, 1],
          [1.08, 0],
          [1, -1],
          [0, -1.08],
          [-1, -1],
          [-1.08, 0],
          [-1, 1],
        ].map(
          ([x = 0, y = 0]) =>
            [
              buckle[0] + x * 0.0165 * s,
              buckle[1] + y * 0.0145 * s,
              buckle[2] + 0.004 * s,
            ] as Vec3,
        ),
        [0.0032 * s],
        { loop: true },
      ),
    }),
  ];
}

/** A cone of card on the crown, striped, with a pompom: `tilt` metres off straight. */
function partyHat(fit: Fitting, tint: Tint, tilt: number): AvatarShape[] {
  const { avatar, rig, s, head } = fit;
  const over = hairRadii(avatar, rig, head);
  const [cx, cy, cz] = head.centre;
  // In front of a bun, on top of anything else.
  const forward = avatar.hairstyle === "bun" ? 0.035 : 0.012;
  const foot: Vec3 = [
    cx + tilt * 0.5 * s,
    cy + over[1] * 0.93,
    cz + forward * s,
  ];
  const tall = 0.185 * s;
  const wide = 0.066 * s;
  const at = (angle: number, up: number, lift = 0): Vec3 => [
    foot[0] + tilt * 1.6 * up * s + Math.sin(angle) * (wide * (1 - up) + lift),
    foot[1] + up * tall - Math.sin(angle) * (1 - up) * tilt * 0.4 * s,
    foot[2] - 0.02 * up * s + Math.cos(angle) * (wide * (1 - up) + lift),
  ];
  return [
    surface({
      name: "party hat",
      bone: "head",
      tint,
      finish: "plastic",
      across: 26,
      along: 8,
      point: (u, v) => at(angleAt(u), 1 - v),
    }),
    // Stripes winding up it.
    ...[0, 1, 2].map((index) =>
      surface({
        name: `party hat stripe ${String(index + 1)}`,
        bone: "head",
        tint: { swatch: "#ffe066" },
        finish: "plastic",
        across: 3,
        along: 22,
        awayFrom: [foot[0], foot[1] + tall * 0.3, foot[2]],
        point: (u, v) => {
          const up = v * 0.93;
          return at(index * 2.094 + v * 3.6 + (u - 0.5) * 0.5, up, 0.0012 * s);
        },
      }),
    ),
    fur(
      "party hat trim",
      "head",
      { swatch: "#ffe066" },
      ringOf(16, (angle) => at(angle, 0.01)),
      0.0085 * s,
      { along: 30 },
    ),
    ball(
      "party hat pompom",
      "head",
      { swatch: "#ffe066" },
      at(0, 1),
      0.021 * s,
    ),
  ];
}

/** A flush on both cheeks. */
const rosyCheeks = (fit: Fitting): AvatarShape[] =>
  bothSides((sign, side) =>
    blot(
      `${side} rosy cheek`,
      "head",
      { blend: "skin", towards: "#e05a66", amount: 0.24 },
      fit.head.face,
      [
        fit.head.centre[0] + sign * 0.052 * fit.s,
        fit.head.centre[1] - 0.03 * fit.s,
      ],
      [0.0165 * fit.s, 0.0125 * fit.s],
      0.0012 * fit.s,
      { finish: "skin" },
    ),
  );

/** A drink in the right hand: a tumbler, or a flute on a stem. */
function glass(fit: Fitting, flute: boolean, drink: Tint): AvatarShape[] {
  const clear: Tint = { swatch: "#dfe9ee" };
  return flute
    ? [
        turnedInHand(
          fit,
          "flute",
          clear,
          [
            [0, 0],
            [0.026, 0],
            [0.026, 0.002],
            [0.004, 0.006],
            [0.0032, 0.07],
            [0.012, 0.085],
          ],
          "leather",
        ),
        turnedInHand(
          fit,
          "fizz",
          drink,
          [
            [0.012, 0.085],
            [0.0195, 0.12],
            [0.0205, 0.158],
            [0, 0.158],
          ],
          "leather",
        ),
        turnedInHand(
          fit,
          "flute rim",
          clear,
          [
            [0.021, 0.157],
            [0.0205, 0.186],
            [0.0192, 0.186],
            [0.0192, 0.158],
          ],
          "leather",
        ),
      ]
    : [
        turnedInHand(
          fit,
          "tumbler",
          clear,
          [
            [0, 0],
            [0.0285, 0],
            [0.031, 0.006],
            [0.031, 0.014],
          ],
          "leather",
        ),
        turnedInHand(
          fit,
          "drink",
          drink,
          [
            [0.0308, 0.014],
            [0.0335, 0.062],
            [0, 0.062],
          ],
          "leather",
        ),
        turnedInHand(
          fit,
          "tumbler rim",
          clear,
          [
            [0.0338, 0.061],
            [0.0355, 0.094],
            [0.0335, 0.094],
            [0.0322, 0.062],
          ],
          "leather",
        ),
      ];
}

/** The Halloween costumes the Agents wear, one each, by their id. */
export const costumes = [
  "witch hat",
  "devil horns",
  "cat ears",
  "cape",
] as const;
export type Costume = (typeof costumes)[number];

/** An Agent's Halloween costume: the same one for the same Agent. */
export const costumeOf = (agentId: string): Costume =>
  costumes[
    Math.floor(seededRandom(`costume:${agentId}`)() * costumes.length)
  ] ?? "witch hat";

/** A Halloween costume, over the Agent's own clothes. */
export function costumeDress(costume: Costume): Dress {
  return dressed((shapes, fit) => {
    const { avatar, rig, s, head } = fit;
    const over = hairRadii(avatar, rig, head);
    const [cx, cy, cz] = head.centre;
    // On top of the hair, however thick it is.
    const [side, top] = [over[0] / s, over[1] / s];
    switch (costume) {
      case "witch hat":
        return [
          ...underHat(shapes, avatar, rig),
          ...witchHat(fit, { swatch: "#2b2b2b" }, { swatch: "#e07a1f" }, false),
        ];
      case "devil horns":
        return [
          ...shapes,
          ...bothSides((sign, name) =>
            surface({
              name: `${name} horn`,
              bone: "head",
              tint: red,
              finish: "leather",
              across: 11,
              along: 16,
              // Ringed, curving out and back in to a point.
              point: sweep(
                [
                  [side * 0.5, top * 0.8, 0.02],
                  [side * 0.74, top * 1.02, 0.024],
                  [side * 0.8, top * 1.24, 0.018],
                  [side * 0.6, top * 1.46, 0.006],
                ].map(
                  ([x = 0, y = 0, z = 0]) =>
                    [cx + sign * x * s, cy + y * s, cz + z * s] as Vec3,
                ),
                [0.0205 * s, 0.018 * s, 0.0125 * s, 0.0006 * s],
              ),
              shade: (_point, _u, v) =>
                mix(0.7, 1.05, v) * (0.93 + 0.07 * Math.sin(v * 40)),
            }),
          ),
        ];
      case "cat ears":
        return [
          ...shapes,
          ...pointedEars(
            fit,
            black,
            { swatch: "#f4a6b7" },
            {
              root: [side * 0.5, top * 0.82, 0.004],
              tip: [side * 0.78, top * 1.36, 0],
              wide: 0.034,
              finish: "curls",
            },
          ),
        ];
      case "cape":
        return [...shapes, ...cape(fit, black, red, { collar: true })];
    }
  });
}

/** A New Year party hat, in one of a few bright colours by the Agent's id. */
export function partyHatDress(agentId: string): Dress {
  const colours = ["#d64f8f", "#2e6fd8", "#d98e04", "#81b29a", "#5b4b8a"];
  const colour =
    colours[Math.floor(seededRandom(`party:${agentId}`)() * colours.length)] ??
    "#d64f8f";
  return dressed((shapes, fit) => [
    ...shapes,
    ...partyHat(fit, { swatch: colour }, 0.012),
  ]);
}

/**
 * What an Agent wears in season, if anything: its Halloween costume, a
 * New Year party hat, or both on the day they meet.
 */
export function seasonalDress(
  agentId: string,
  season: { readonly costumes: boolean; readonly partyHats: boolean },
): Dress | undefined {
  const dresses = [
    ...(season.costumes ? [costumeDress(costumeOf(agentId))] : []),
    ...(season.partyHats ? [partyHatDress(agentId)] : []),
  ];
  return dresses.length === 0
    ? undefined
    : (shapes, avatar, rig) =>
        dresses.reduce<AvatarShape[]>(
          (worn, dress) => dress(worn, avatar, rig),
          [...shapes],
        );
}
