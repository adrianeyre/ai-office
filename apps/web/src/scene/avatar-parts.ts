import type { Avatar, DeskItemKind } from "@ai-office/shared/avatar";

import { bodyOf, hands } from "./avatar-body.ts";
import { facialHairShapes, hairRadii, hairShapes } from "./avatar-hair.ts";
import { headOf, headShapes, type Head } from "./avatar-head.ts";
import { outfitShapes } from "./avatar-outfits.ts";
import { avatarRig, type Rig } from "./avatar-rig.ts";
import {
  add,
  bothSides,
  surface,
  type AvatarFinish,
  type AvatarShape,
  type Tint,
  type UnboundShape,
} from "./avatar-shapes.ts";
import {
  angleAt,
  bell,
  mix,
  noise,
  smoothstep,
  sweep,
  type SurfacePoint,
} from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";

export {
  avatarFinishes,
  type AvatarFinish,
  type AvatarLod,
  type AvatarShape,
  type AvatarSlot,
  type Dress,
  type ShapeDetail,
  type Tint,
  type UnboundShape,
} from "./avatar-shapes.ts";

// The character kit (PRD FR-13, §7): an Avatar as sculpted surfaces on the
// shared rig, one part for every option of the Avatar Editor, each tinted
// from the Avatar's colours. Like the Office's pieces it is our own, built
// in code at real size, so the kit needs no asset pack and every part fits
// every body. It is data only, without three.js: avatar-geometry.ts turns
// the shapes into one skinned mesh. The head is in avatar-head.ts, the
// hair and beards in avatar-hair.ts, the body in avatar-body.ts and the
// wardrobe in avatar-outfits.ts; here are the glasses and accessories, the
// whole Avatar, and what stands on its desk.

/** Gold is the mustard outfit swatch. */
const gold: Tint = { swatch: "#d98e04" };

function glasses(avatar: Avatar, rig: Rig, head: Head): AvatarShape[] {
  const style = avatar.glasses;
  if (style === "none") {
    return [];
  }
  const s = rig.scale;
  const frame = { bone: "head", tint: "ink", finish: "plastic" } as const;
  const [eyeX, eyeY] = head.eye(1);
  // Just clear of the lashes and the bridge of the nose.
  const z = head.on(0, 0.012)[2] + 0.0035 * s;
  const [wide, high] = {
    round: [0.0245, 0.0235],
    square: [0.0275, 0.0195],
    "cat-eye": [0.0275, 0.019],
  }[style] as [number, number];
  /** The lens's outline: a superellipse, winged for a cat's eye. */
  const rimAt = (sign: 1 | -1, turn: number): Vec3 => {
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const square = style === "round" ? 1 : style === "square" ? 0.5 : 0.72;
    const x = Math.sign(cos) * Math.abs(cos) ** square * wide;
    const y = Math.sign(sin) * Math.abs(sin) ** square * high;
    const wing =
      style === "cat-eye"
        ? 0.0095 * smoothstep(0.2, 1, cos) * smoothstep(-0.2, 0.8, sin)
        : 0;
    // Wrapped a little round the face.
    const out = eyeX / s + x + wing * 0.6;
    return [
      sign * out * s,
      eyeY + (y + wing) * s,
      z - Math.max(out - 0.03, 0) * 0.32 * s,
    ];
  };
  const hinge = (sign: 1 | -1) =>
    add(rimAt(sign, 0.32), [sign * 0.002 * s, 0, 0]);
  return [
    ...bothSides((sign, side) =>
      surface({
        ...frame,
        name: `${side} rim`,
        across: 5,
        along: 24,
        point: sweep(
          Array.from({ length: 25 }, (_, index) =>
            rimAt(sign, (index / 24) * Math.PI * 2),
          ),
          [(style === "round" ? 0.0017 : 0.0023) * s],
          { loop: true },
        ),
      }),
    ),
    surface({
      ...frame,
      name: "bridge",
      across: 6,
      along: 8,
      point: sweep(
        [
          rimAt(-1, Math.PI * 0.86),
          [0, eyeY + 0.0075 * s, z + 0.002 * s],
          rimAt(1, Math.PI * 0.86),
        ],
        [0.0018 * s],
      ),
    }),
    ...bothSides((sign, side) => {
      const ear = head.centre[2] - 0.004 * s;
      const beside = head.skull.section(eyeY).width + 0.0035 * s;
      return surface({
        ...frame,
        name: `${side} temple`,
        across: 5,
        along: 8,
        point: sweep(
          [
            hinge(sign),
            [
              sign * (beside - 0.004 * s),
              eyeY + 0.006 * s,
              head.centre[2] + 0.05 * s,
            ],
            [sign * beside, eyeY + 0.004 * s, ear],
            [sign * (beside - 0.002 * s), eyeY - 0.014 * s, ear - 0.02 * s],
          ],
          [0.0021 * s, 0.0019 * s, 0.0019 * s, 0.0016 * s],
          { facing: [1, 0, 0], flat: 0.6 },
        ),
      });
    }),
  ];
}

function accessory(
  kind: Avatar["accessories"][number],
  avatar: Avatar,
  rig: Rig,
  head: Head,
): AvatarShape[] {
  const s = rig.scale;
  const c = head.centre;
  const over = hairRadii(avatar, rig, head);
  switch (kind) {
    case "headphones": {
      const ear = head.skull.section(c[1]).width;
      const top = over[1] + 0.006 * s;
      const cupAt = (sign: 1 | -1, out: number): Vec3 => [
        sign * (ear + out * s),
        c[1] - 0.01 * s,
        c[2] - 0.004 * s,
      ];
      const arch = Array.from({ length: 13 }, (_, index): Vec3 => {
        const turn = ((index / 12) * 2 - 1) * Math.PI * 0.5;
        const wide = Math.max(over[0] + 0.004 * s, ear + 0.022 * s);
        return [
          Math.sin(turn) * wide,
          c[1] + 0.012 * s + Math.cos(turn) ** 0.85 * (top - 0.012 * s),
          c[2] - 0.004 * s,
        ];
      });
      return [
        surface({
          name: "headphone band",
          bone: "head",
          tint: "ink",
          finish: "plastic",
          across: 8,
          along: 20,
          point: sweep(arch, [0.0105 * s], { flat: 0.42, facing: [0, 0, 1] }),
        }),
        surface({
          name: "headphone pad",
          bone: "head",
          tint: "secondary",
          finish: "leather",
          across: 9,
          along: 14,
          point: sweep(
            arch
              .slice(4, 9)
              .map(([x, y, z]) => [x * 0.985, y - 0.005 * s, z] as Vec3),
            [0.0125 * s],
            { flat: 0.5, facing: [0, 0, 1] },
          ),
        }),
        ...bothSides((sign, side) => [
          surface({
            name: `${side} ear cushion`,
            bone: "head",
            tint: "ink",
            finish: "leather",
            across: 16,
            along: 6,
            point: turned(cupAt(sign, -0.002), sign, s, [
              [0, 0.001],
              [0.022, 0.001],
              [0.034, 0.004],
              [0.0375, 0.011],
              [0.034, 0.018],
              [0.02, 0.019],
              [0, 0.019],
            ]),
          }),
          surface({
            name: `${side} ear cup`,
            bone: "head",
            tint: "secondary",
            finish: "plastic",
            across: 16,
            along: 6,
            point: turned(cupAt(sign, 0.014), sign, s, [
              [0, 0],
              [0.031, 0],
              [0.034, 0.004],
              [0.0325, 0.014],
              [0.026, 0.0185],
              [0.0135, 0.0175],
              [0, 0.0165],
            ]),
          }),
        ]).flat(),
      ];
    }
    case "earrings":
      return bothSides((sign, side) => {
        const lobe: Vec3 = [
          sign * (head.skull.section(c[1] - 0.04 * s).width + 0.0065 * s),
          c[1] - 0.045 * s,
          c[2] - 0.003 * s,
        ];
        return surface({
          name: `${side} earring`,
          bone: "head",
          tint: gold,
          finish: "metal",
          across: 5,
          along: 14,
          point: sweep(
            Array.from({ length: 13 }, (_, index): Vec3 => {
              const turn = (index / 12) * Math.PI * 2;
              return add(lobe, [
                sign * 0.002 * s,
                (Math.cos(turn) * 0.0105 - 0.009) * s,
                Math.sin(turn) * 0.0105 * s,
              ]);
            }),
            [0.0018 * s],
            { loop: true, facing: [1, 0, 0] },
          ),
        });
      });
    case "watch": {
      const wrist = add(rig.joints.leftHand, [0, 0.026 * s, 0]);
      const wide = 0.0265 * s * (rig.limbRadii.forearm / (0.04 * s));
      // Over a sleeve's cuff, if there is one.
      const out = [
        "t-shirt",
        "polo",
        "dress",
        "overalls",
        "waistcoat",
      ].includes(avatar.outfit.style)
        ? 0.0015 * s
        : 0.0125 * s;
      const face = add(wrist, [wide * 0.86 + out, 0, 0]);
      return [
        surface({
          name: "watch strap",
          bone: "leftForearm",
          tint: "ink",
          finish: "leather",
          across: 6,
          along: 18,
          point: sweep(
            Array.from({ length: 17 }, (_, index): Vec3 => {
              const turn = (index / 16) * Math.PI * 2;
              return add(wrist, [
                Math.cos(turn) * (wide * 0.86 + out),
                0,
                Math.sin(turn) * (wide * 1.08 + out),
              ]);
            }),
            [0.0085 * s],
            { loop: true, facing: [0, 1, 0], flat: 1 },
          ),
        }),
        surface({
          name: "watch case",
          bone: "leftForearm",
          tint: "metal-light",
          finish: "metal",
          across: 18,
          along: 6,
          point: turned(face, 1, s, [
            [0, 0],
            [0.0165, 0],
            [0.018, 0.004],
            [0.0165, 0.0095],
            [0.0145, 0.0098],
          ]),
        }),
        surface({
          name: "watch face",
          bone: "leftForearm",
          tint: "paper",
          finish: "plastic",
          across: 16,
          along: 2,
          point: turned(face, 1, s, [
            [0.0145, 0.0092],
            [0, 0.0098],
          ]),
        }),
      ];
    }
    case "scarf": {
      const neck = add(rig.joints.neck, [0, 0.014 * s, -0.002 * s]);
      const wound = (
        name: string,
        out: number,
        up: number,
        thick: number,
        seed: number,
      ) =>
        surface({
          name,
          bone: "chest",
          tint: "secondary",
          finish: "knit",
          across: 10,
          along: 24,
          point: (u, v) => {
            const angle = angleAt(v);
            const around = angleAt(u);
            const ahead = Math.cos(angle);
            const fat =
              thick *
              (1 +
                0.16 * Math.sin(angle * 3 + seed) +
                0.1 * noise(angle * 2, around, seed));
            const reach = (0.063 + out) * s + Math.sin(around) * fat * s;
            return [
              neck[0] + Math.sin(angle) * reach,
              neck[1] +
                (up -
                  0.016 * ahead +
                  Math.cos(around) * fat * 1.15 +
                  0.004 * Math.sin(angle * 2 + seed)) *
                  s,
              neck[2] + ahead * reach * 0.98,
            ];
          },
          shade: (_point, u) =>
            mix(0.7, 1.02, smoothstep(-1, 0.4, Math.sin(angleAt(u)))),
        });
      const end = (x: number, long: number, twist: number, index: number) => {
        const deep = rig.build.depth;
        const from = add(neck, [x * 0.55 * s, -0.012 * s, 0.083 * s]);
        return surface({
          name: `scarf end ${String(index)}`,
          bone: "chest",
          tint: "secondary",
          finish: "knit",
          across: 8,
          along: 10,
          point: sweep(
            [
              from,
              add(neck, [
                x * 0.9 * s,
                -0.08 * s,
                (0.118 + 0.012 * index) * deep * s,
              ]),
              add(neck, [
                x * s,
                -long * 0.62 * s,
                (0.13 + 0.01 * index) * deep * s,
              ]),
              add(neck, [
                (x + twist) * s,
                -long * s,
                (0.124 + 0.01 * index) * deep * s,
              ]),
            ],
            [0.024 * s, 0.03 * s, 0.0325 * s, 0.034 * s],
            { flat: 0.3 },
          ),
          shade: (_point, u, v) =>
            mix(0.86, 1, Math.abs(Math.sin(u * 14))) * (v > 0.86 ? 0.86 : 1),
        });
      };
      return [
        wound("scarf", 0.008, 0.002, 0.0205, 1),
        wound("scarf turn", 0.0015, 0.024, 0.0165, 4),
        end(0.03, 0.29, 0.008, 1),
        end(0.052, 0.225, 0.014, 0),
      ];
    }
    case "cap": {
      const base = c[1] + over[1] * 0.3;
      const capAt = (angle: number, up: number, lift: number): Vec3 => {
        const round = Math.sqrt(Math.max(1 - up ** 2.3, 0));
        return [
          c[0] + Math.sin(angle) * (over[0] * round + lift * s),
          c[1] + up * over[1] + lift * 0.4 * s,
          c[2] + Math.cos(angle) * (over[2] * round + lift * s),
        ];
      };
      const seam = (angle: number) => bell(Math.abs(Math.sin(angle * 3)), 0.1);
      return [
        surface({
          name: "cap",
          bone: "head",
          tint: "secondary",
          finish: "fabric",
          across: 36,
          along: 10,
          // Six panels, seamed, over a band that turns under.
          point: (u, v, _across, along) => {
            const angle = angleAt(u);
            const row = Math.round(v * along);
            const turn = Math.min(v / 0.94, 1) * Math.acos(0.27);
            const lift = row === along ? 0.001 : 0.0065 - 0.0014 * seam(angle);
            return capAt(angle, Math.cos(turn), lift);
          },
          shade: (_point, u, v) =>
            (1 - 0.22 * seam(angleAt(u)) * smoothstep(0.05, 0.2, v)) *
            (v > 0.8 ? 0.9 : 1),
        }),
        {
          name: "cap button",
          kind: "ellipsoid",
          bone: "head",
          tint: "secondary",
          finish: "fabric",
          detail: "tiny",
          at: [c[0], c[1] + over[1] + 0.005 * s, c[2]],
          radii: [0.007 * s, 0.0045 * s, 0.007 * s],
        },
        surface({
          name: "cap peak",
          bone: "head",
          tint: "secondary",
          finish: "fabric",
          across: 16,
          along: 8,
          // Out from the band and back beneath, curved down at the sides.
          point: (u, v) => {
            const angle = (u * 2 - 1) * 1.12;
            const out = Math.sin(Math.PI * v);
            const reach =
              Math.cos((angle / 1.12) * (Math.PI / 2)) ** 0.55 * 0.072 * s;
            const [x, , z] = capAt(angle, 0.3, 0.004);
            const far = out * reach;
            const bend = Math.abs(angle) ** 2 * 0.0125 * s;
            return [
              x + Math.sin(angle) * far * 0.35,
              base -
                far * 0.2 -
                bend * (0.4 + out) +
                (v < 0.5 ? 0.0022 : -0.0022) * s,
              z + far,
            ];
          },
          awayFrom: [c[0], base - 0.02 * s, c[2]],
          shade: (_point, _u, v) => (v > 0.5 ? 0.6 : 1),
        }),
      ];
    }
  }
}

/** A turned part facing out from the side of the body: `[radius, out]` pairs, in metres on an average Avatar. */
const turned =
  (
    at: Vec3,
    sign: 1 | -1,
    s: number,
    profile: readonly (readonly [number, number])[],
  ): SurfacePoint =>
  (u, v) => {
    const place = v * (profile.length - 1);
    const index = Math.min(Math.floor(place), profile.length - 2);
    const [from = [0, 0], to = [0, 0]] = profile.slice(index, index + 2);
    const radius = mix(from[0], to[0], place - index) * s;
    const out = mix(from[1], to[1], place - index) * s;
    const angle = angleAt(u);
    return [
      at[0] + sign * out,
      at[1] + Math.cos(angle) * radius,
      at[2] + Math.sin(angle) * radius,
    ];
  };

/**
 * Where a hat sits on an Avatar: its head's centre, the radii over its
 * hair, and its scale; for seasonal hats, costumes and the actors'.
 */
export interface HatFrame {
  readonly centre: Vec3;
  readonly over: Vec3;
  readonly scale: number;
  /** The head itself, for what is worn on its face. */
  readonly head: Head;
}

export function hatFrame(avatar: Avatar, rig: Rig): HatFrame {
  const head = headOf(avatar, rig);
  return {
    centre: head.centre,
    over: hairRadii(avatar, rig, head),
    scale: rig.scale,
    head,
  };
}

/** Every shape of an Avatar, on its rig. */
export function avatarShapes(
  avatar: Avatar,
  rig: Rig = avatarRig(avatar),
): AvatarShape[] {
  const head = headOf(avatar, rig);
  return [
    ...headShapes(avatar, rig, head),
    ...hands(rig),
    ...outfitShapes(avatar, bodyOf(avatar, rig)),
    ...hairShapes(avatar, rig, head),
    ...facialHairShapes(avatar, rig, head),
    ...glasses(avatar, rig, head),
    ...avatar.accessories.flatMap((kind) => accessory(kind, avatar, rig, head)),
  ];
}

/** A mascot's shapes, standing on the desk at the origin, facing +z. */
type MascotShape = UnboundShape;

/** A mascot's shape as written: plastic and tiny unless it says otherwise. */
type MascotInput = UnboundShape extends infer Each
  ? Each extends UnboundShape
    ? Omit<Each, "finish" | "detail"> & { readonly finish?: AvatarFinish }
    : never
  : never;

const mascotShape = (shape: MascotInput): MascotShape =>
  ({ finish: "plastic", detail: "tiny", ...shape }) as unknown as MascotShape;

/**
 * The desk mascots (FR-13): a small figure on the Agent's desk, its body
 * in the Avatar's secondary colour, 8 to 12 cm tall.
 */
export function mascotShapes(mascot: Avatar["deskMascot"]): MascotShape[] {
  const eyes = (y: number, z: number, apart: number): MascotShape[] =>
    [1, -1].map((sign) =>
      mascotShape({
        name: `${sign === 1 ? "left" : "right"} eye`,
        kind: "ellipsoid",
        tint: "ink",
        at: [sign * apart, y, z],
        radii: [0.005, 0.006, 0.004],
      }),
    );
  const pot = (top: number): MascotShape =>
    mascotShape({
      name: "pot",
      kind: "frustum",
      tint: "secondary",
      from: [0, 0, 0],
      to: [0, top, 0],
      radii: [0.026, 0.034],
    });
  switch (mascot) {
    case "cactus":
      return [
        pot(0.04),
        mascotShape({
          name: "stem",
          kind: "capsule",
          tint: "plant",
          from: [0, 0.05, 0],
          to: [0, 0.1, 0],
          radii: [0.022, 0.02],
        }),
        mascotShape({
          name: "arm",
          kind: "capsule",
          tint: "plant",
          from: [0.02, 0.07, 0],
          to: [0.038, 0.095, 0],
          radii: [0.009, 0.008],
        }),
      ];
    case "rubber-duck":
      return [
        mascotShape({
          name: "body",
          kind: "ellipsoid",
          tint: "secondary",
          at: [0, 0.025, 0],
          radii: [0.035, 0.025, 0.045],
        }),
        mascotShape({
          name: "head",
          kind: "ellipsoid",
          tint: "secondary",
          at: [0, 0.062, 0.02],
          radii: [0.022, 0.022, 0.022],
        }),
        mascotShape({
          name: "beak",
          kind: "ellipsoid",
          tint: { swatch: "#e07a5f" },
          at: [0, 0.058, 0.044],
          radii: [0.012, 0.005, 0.01],
        }),
        ...eyes(0.068, 0.038, 0.01),
      ];
    case "robot":
      return [
        mascotShape({
          name: "body",
          kind: "box",
          tint: "secondary",
          at: [0, 0.03, 0],
          size: [0.05, 0.05, 0.035],
        }),
        mascotShape({
          name: "head",
          kind: "box",
          tint: "metal-light",
          finish: "metal",
          at: [0, 0.075, 0],
          size: [0.04, 0.035, 0.035],
        }),
        ...eyes(0.078, 0.018, 0.01),
        mascotShape({
          name: "antenna",
          kind: "capsule",
          tint: "ink",
          from: [0, 0.095, 0],
          to: [0, 0.11, 0],
          radii: [0.003, 0.006],
        }),
      ];
    case "cat":
      return [
        mascotShape({
          name: "body",
          kind: "ellipsoid",
          tint: "secondary",
          at: [0, 0.03, -0.005],
          radii: [0.028, 0.03, 0.035],
        }),
        mascotShape({
          name: "head",
          kind: "ellipsoid",
          tint: "secondary",
          at: [0, 0.07, 0.015],
          radii: [0.024, 0.021, 0.021],
        }),
        ...[1, -1].map((sign) =>
          mascotShape({
            name: `${sign === 1 ? "left" : "right"} ear`,
            kind: "frustum",
            tint: "secondary",
            from: [sign * 0.013, 0.083, 0.015],
            to: [sign * 0.017, 0.1, 0.015],
            radii: [0.008, 0.001],
          }),
        ),
        ...eyes(0.072, 0.034, 0.009),
        mascotShape({
          name: "tail",
          kind: "capsule",
          tint: "secondary",
          from: [0.01, 0.015, -0.035],
          to: [0.03, 0.06, -0.05],
          radii: [0.006, 0.005],
        }),
      ];
    case "bonsai":
      return [
        mascotShape({
          name: "pot",
          kind: "box",
          tint: "secondary",
          at: [0, 0.012, 0],
          size: [0.08, 0.024, 0.05],
        }),
        mascotShape({
          name: "trunk",
          kind: "capsule",
          tint: "floor-wood",
          finish: "fabric",
          from: [0, 0.024, 0],
          to: [0.015, 0.07, 0],
          radii: [0.008, 0.005],
        }),
        ...(
          [
            [-0.012, 0.075, 0, 0.026],
            [0.025, 0.08, 0.005, 0.02],
            [0.005, 0.095, -0.008, 0.018],
          ] as const
        ).map(([x, y, z, r], index) =>
          mascotShape({
            name: `leaves ${String(index + 1)}`,
            kind: "ellipsoid",
            tint: "plant",
            at: [x, y, z],
            radii: [r, r * 0.7, r],
          }),
        ),
      ];
    case "dinosaur":
      return [
        mascotShape({
          name: "body",
          kind: "ellipsoid",
          tint: "secondary",
          at: [0, 0.035, 0],
          radii: [0.025, 0.025, 0.04],
        }),
        mascotShape({
          name: "neck",
          kind: "capsule",
          tint: "secondary",
          from: [0, 0.045, 0.025],
          to: [0, 0.08, 0.04],
          radii: [0.014, 0.012],
        }),
        mascotShape({
          name: "head",
          kind: "ellipsoid",
          tint: "secondary",
          at: [0, 0.088, 0.05],
          radii: [0.015, 0.013, 0.022],
        }),
        mascotShape({
          name: "tail",
          kind: "capsule",
          tint: "secondary",
          from: [0, 0.035, -0.035],
          to: [0, 0.015, -0.075],
          radii: [0.013, 0.004],
        }),
        ...[
          [1, 1],
          [1, -1],
          [-1, 1],
          [-1, -1],
        ].map(([side = 1, end = 1]) =>
          mascotShape({
            name: "leg",
            kind: "capsule",
            tint: "secondary",
            from: [side * 0.016, 0.02, end * 0.02],
            to: [side * 0.017, 0.005, end * 0.02],
            radii: [0.007, 0.006],
          }),
        ),
        ...eyes(0.094, 0.064, 0.008),
      ];
  }
}

/** A pen's or pencil's ink, a sticky note's yellow and an apple's red. */
const deskSwatches = {
  ink: { swatch: "#1f3a5f" },
  yellow: { swatch: "#ffe066" },
  wood: { swatch: "#d9b26f" },
  red: { swatch: "#c0392b" },
  pink: { swatch: "#f4a6b7" },
  blue: { swatch: "#3f88c5" },
  gold: { swatch: "#d98e04" },
  white: { swatch: "#f7f5f0" },
} as const satisfies Record<string, Tint>;

/**
 * A desk item's shapes (FR-13): lying or standing on the desk at the
 * origin, facing +z, the Agent's side. Each fits in a 10 cm square, so it
 * sits in its slot clear of the desk's dressing; some take the Avatar's
 * secondary colour.
 */
export function deskItemShapes(item: DeskItemKind): MascotShape[] {
  const slab = (
    name: string,
    tint: Tint,
    size: Vec3,
    at: Vec3 = [0, size[1] / 2, 0],
    rotation?: Vec3,
  ): MascotShape =>
    mascotShape({
      name,
      kind: "box",
      tint,
      size,
      at,
      ...(rotation === undefined ? {} : { rotation }),
    });
  const stick = (
    name: string,
    tint: Tint,
    from: Vec3,
    to: Vec3,
    radius: number,
  ): MascotShape =>
    mascotShape({
      name,
      kind: "capsule",
      tint,
      from,
      to,
      radii: [radius, radius],
    });
  const drum = (
    name: string,
    tint: Tint,
    from: Vec3,
    to: Vec3,
    radii: readonly [number, number],
  ): MascotShape =>
    mascotShape({ name, kind: "frustum", tint, from, to, radii });
  switch (item) {
    case "laptop":
      return [
        slab("base", "metal-light", [0.1, 0.006, 0.07]),
        slab("keys", "metal-dark", [0.085, 0.001, 0.035], [0, 0.0065, 0.01]),
        slab(
          "lid",
          "metal-light",
          [0.1, 0.065, 0.004],
          [0, 0.036, -0.04],
          [-0.25, 0, 0],
        ),
        slab(
          "screen",
          "screen-glow",
          [0.088, 0.054, 0.001],
          [0, 0.036, -0.037],
          [-0.25, 0, 0],
        ),
      ];
    case "pen":
      return [
        stick(
          "barrel",
          deskSwatches.ink,
          [-0.045, 0.005, 0],
          [0.04, 0.005, 0.01],
          0.004,
        ),
        stick(
          "clip",
          "metal-light",
          [-0.04, 0.009, 0],
          [-0.02, 0.009, 0.003],
          0.0015,
        ),
      ];
    case "pencil":
      return [
        stick(
          "body",
          deskSwatches.yellow,
          [-0.04, 0.004, -0.01],
          [0.035, 0.004, 0.01],
          0.004,
        ),
        drum(
          "tip",
          deskSwatches.wood,
          [0.035, 0.004, 0.01],
          [0.047, 0.004, 0.013],
          [0.004, 0.001],
        ),
        stick(
          "rubber",
          deskSwatches.pink,
          [-0.047, 0.004, -0.012],
          [-0.04, 0.004, -0.01],
          0.004,
        ),
      ];
    case "paper":
      return [
        slab("sheet", "paper", [0.07, 0.002, 0.1], undefined, [0, 0.15, 0]),
        slab(
          "sheet under",
          "paper",
          [0.07, 0.002, 0.1],
          [0.004, 0.003, 0.002],
          [0, -0.1, 0],
        ),
      ];
    case "ruler":
      return [
        slab(
          "ruler",
          deskSwatches.wood,
          [0.1, 0.003, 0.022],
          undefined,
          [0, 0.3, 0],
        ),
        slab("marks", "ink", [0.09, 0.001, 0.004], [0, 0.0035, 0], [0, 0.3, 0]),
      ];
    case "notebook":
      return [
        slab("pages", "paper", [0.066, 0.012, 0.092]),
        slab("cover", "secondary", [0.07, 0.003, 0.095], [0, 0.0135, 0]),
        slab("band", "ink", [0.004, 0.0035, 0.095], [0.025, 0.0137, 0]),
      ];
    case "coffee-mug":
      return [
        drum("mug", "secondary", [0, 0, 0], [0, 0.075, 0], [0.026, 0.028]),
        drum(
          "coffee",
          { swatch: "#4a3021" },
          [0, 0.07, 0],
          [0, 0.0705, 0],
          [0.025, 0.025],
        ),
        mascotShape({
          name: "handle",
          kind: "torus",
          tint: "secondary",
          at: [0.03, 0.04, 0],
          radius: 0.016,
          tube: 0.004,
        }),
      ];
    case "stapler":
      return [
        slab("base", "ink", [0.028, 0.008, 0.09]),
        slab(
          "arm",
          "secondary",
          [0.026, 0.014, 0.085],
          [0, 0.017, -0.002],
          [0.05, 0, 0],
        ),
      ];
    case "desk-lamp":
      return [
        drum("base", "metal-dark", [0, 0, 0], [0, 0.01, 0], [0.035, 0.035]),
        stick(
          "lower arm",
          "metal-dark",
          [0, 0.01, -0.01],
          [0, 0.1, -0.03],
          0.004,
        ),
        stick(
          "upper arm",
          "metal-dark",
          [0, 0.1, -0.03],
          [0, 0.14, 0.02],
          0.004,
        ),
        drum(
          "shade",
          "secondary",
          [0, 0.15, 0.02],
          [0, 0.12, 0.04],
          [0.012, 0.03],
        ),
        mascotShape({
          name: "bulb",
          kind: "ellipsoid",
          tint: "lamp",
          at: [0, 0.122, 0.04],
          radii: [0.012, 0.006, 0.012],
        }),
      ];
    case "potted-plant":
      return [
        drum("pot", "ceramic", [0, 0, 0], [0, 0.06, 0], [0.03, 0.038]),
        mascotShape({
          name: "leaves",
          kind: "ellipsoid",
          tint: "plant",
          at: [0, 0.1, 0],
          radii: [0.045, 0.05, 0.045],
        }),
      ];
    case "sticky-notes":
      return [
        slab("pad", deskSwatches.yellow, [0.05, 0.012, 0.05]),
        slab(
          "loose note",
          deskSwatches.yellow,
          [0.05, 0.001, 0.05],
          [0.02, 0.0125, 0.01],
          [0, 0.4, 0],
        ),
      ];
    case "calculator":
      return [
        slab("body", "metal-dark", [0.06, 0.01, 0.09]),
        slab(
          "display",
          "screen-glow",
          [0.048, 0.001, 0.018],
          [0, 0.0105, -0.03],
        ),
        slab("keys", "paper", [0.048, 0.002, 0.05], [0, 0.011, 0.012]),
      ];
    case "scissors":
      return [
        stick(
          "blade",
          "metal-light",
          [-0.01, 0.004, 0.015],
          [0.03, 0.004, -0.04],
          0.0035,
        ),
        stick(
          "other blade",
          "metal-light",
          [0.01, 0.004, 0.015],
          [-0.03, 0.004, -0.04],
          0.0035,
        ),
        ...[-1, 1].map((side) =>
          mascotShape({
            name: side === 1 ? "right handle" : "left handle",
            kind: "torus",
            tint: "secondary",
            at: [side * 0.016, 0.004, 0.03],
            rotation: [Math.PI / 2, 0, 0],
            radius: 0.013,
            tube: 0.0035,
          }),
        ),
      ];
    case "tape-dispenser":
      return [
        slab("base", "ink", [0.04, 0.03, 0.09]),
        mascotShape({
          name: "tape",
          kind: "torus",
          tint: "glass",
          at: [0, 0.05, -0.01],
          rotation: [0, Math.PI / 2, 0],
          radius: 0.022,
          tube: 0.008,
        }),
      ];
    case "paper-clips":
      return [
        drum("dish", "metal-dark", [0, 0, 0], [0, 0.012, 0], [0.035, 0.04]),
        ...[0, 1, 2].map((index) =>
          mascotShape({
            name: `clip ${String(index + 1)}`,
            kind: "torus",
            tint: "metal-light",
            at: [(index - 1) * 0.015, 0.014, (index % 2) * 0.01 - 0.005],
            rotation: [Math.PI / 2, 0, index],
            radius: 0.008,
            tube: 0.0012,
            sides: 4,
            scale: [1, 1.8, 1],
          }),
        ),
      ];
    case "pen-pot":
      return [
        drum("pot", "secondary", [0, 0, 0], [0, 0.09, 0], [0.03, 0.03]),
        stick(
          "pen",
          deskSwatches.ink,
          [0.008, 0.05, 0],
          [0.018, 0.13, 0.008],
          0.004,
        ),
        stick(
          "pencil",
          deskSwatches.yellow,
          [-0.008, 0.05, 0.005],
          [-0.02, 0.135, 0.012],
          0.004,
        ),
        stick(
          "highlighter",
          "state-ok",
          [0, 0.05, -0.008],
          [-0.004, 0.12, -0.02],
          0.006,
        ),
      ];
    case "headphones":
      return [
        mascotShape({
          name: "band",
          kind: "torus",
          tint: "metal-dark",
          at: [0, 0.006, 0],
          rotation: [Math.PI / 2, 0, 0],
          radius: 0.04,
          tube: 0.004,
          arc: 0.5,
        }),
        ...[-1, 1].map((side) =>
          mascotShape({
            name: side === 1 ? "right cup" : "left cup",
            kind: "ellipsoid",
            tint: "secondary",
            at: [side * 0.04, 0.012, 0.01],
            radii: [0.014, 0.012, 0.02],
          }),
        ),
      ];
    case "phone":
      return [
        slab("phone", "ink", [0.04, 0.008, 0.08], undefined, [0, -0.2, 0]),
        slab(
          "screen",
          "screen-glow",
          [0.035, 0.001, 0.07],
          [0, 0.0085, 0],
          [0, -0.2, 0],
        ),
      ];
    case "tablet":
      return [
        slab("tablet", "ink", [0.075, 0.007, 0.1]),
        slab("screen", "screen-glow", [0.066, 0.001, 0.088], [0, 0.0075, 0]),
      ];
    case "water-bottle":
      return [
        stick("bottle", deskSwatches.blue, [0, 0.022, 0], [0, 0.13, 0], 0.022),
        drum("cap", "metal-dark", [0, 0.14, 0], [0, 0.165, 0], [0.014, 0.014]),
      ];
    case "book-stack":
      return [
        slab("bottom book", "stage-work", [0.07, 0.018, 0.095]),
        slab(
          "middle book",
          "secondary",
          [0.066, 0.016, 0.09],
          [0.003, 0.026, 0],
          [0, 0.15, 0],
        ),
        slab(
          "top book",
          "stage-docs",
          [0.06, 0.014, 0.085],
          [-0.002, 0.041, 0.002],
          [0, -0.12, 0],
        ),
      ];
    case "desk-clock":
      return [
        drum(
          "case",
          "secondary",
          [0, 0.04, -0.008],
          [0, 0.04, 0.008],
          [0.036, 0.036],
        ),
        drum("face", "paper", [0, 0.04, 0.008], [0, 0.04, 0.009], [0.03, 0.03]),
        slab("hour hand", "ink", [0.003, 0.016, 0.001], [0, 0.047, 0.0095]),
        slab("minute hand", "ink", [0.022, 0.003, 0.001], [0.01, 0.04, 0.0095]),
        slab("foot", "secondary", [0.03, 0.006, 0.02], [0, 0.003, 0]),
      ];
    case "photo-frame":
      return [
        slab(
          "frame",
          "metal-dark",
          [0.07, 0.09, 0.008],
          [0, 0.044, 0],
          [-0.2, 0, 0],
        ),
        slab(
          "photo",
          "secondary",
          [0.056, 0.074, 0.001],
          [0, 0.044, 0.0045],
          [-0.2, 0, 0],
        ),
        slab(
          "stand",
          "metal-dark",
          [0.01, 0.06, 0.004],
          [0, 0.03, -0.02],
          [0.4, 0, 0],
        ),
      ];
    case "tissue-box":
      return [
        slab("box", "secondary", [0.09, 0.055, 0.06]),
        mascotShape({
          name: "tissue",
          kind: "ellipsoid",
          tint: deskSwatches.white,
          at: [0, 0.062, 0],
          radii: [0.018, 0.014, 0.012],
        }),
      ];
    case "eraser":
      return [
        slab(
          "eraser",
          deskSwatches.pink,
          [0.045, 0.012, 0.022],
          undefined,
          [0, 0.3, 0],
        ),
        slab(
          "sleeve",
          deskSwatches.blue,
          [0.02, 0.013, 0.023],
          [-0.008, 0.0065, -0.003],
          [0, 0.3, 0],
        ),
      ];
    case "highlighter":
      return [
        stick(
          "body",
          deskSwatches.yellow,
          [-0.04, 0.007, 0.01],
          [0.03, 0.007, -0.01],
          0.007,
        ),
        stick(
          "cap",
          "ink",
          [0.03, 0.007, -0.01],
          [0.047, 0.007, -0.015],
          0.0072,
        ),
      ];
    case "envelope":
      return [
        slab(
          "envelope",
          deskSwatches.white,
          [0.09, 0.003, 0.06],
          undefined,
          [0, -0.15, 0],
        ),
        slab(
          "stamp",
          "state-critical",
          [0.014, 0.001, 0.016],
          [0.03, 0.0035, -0.016],
          [0, -0.15, 0],
        ),
      ];
    case "apple":
      return [
        mascotShape({
          name: "apple",
          kind: "ellipsoid",
          tint: deskSwatches.red,
          at: [0, 0.03, 0],
          radii: [0.032, 0.03, 0.032],
        }),
        stick(
          "stalk",
          { swatch: "#4a3021" },
          [0, 0.055, 0],
          [0.004, 0.07, 0],
          0.002,
        ),
        mascotShape({
          name: "leaf",
          kind: "ellipsoid",
          tint: "plant",
          at: [0.012, 0.066, 0],
          radii: [0.01, 0.002, 0.005],
        }),
      ];
    case "trophy":
      return [
        slab("plinth", "metal-dark", [0.05, 0.02, 0.05]),
        stick("stem", deskSwatches.gold, [0, 0.02, 0], [0, 0.06, 0], 0.005),
        drum(
          "cup",
          deskSwatches.gold,
          [0, 0.06, 0],
          [0, 0.11, 0],
          [0.012, 0.03],
        ),
        ...[-1, 1].map((side) =>
          mascotShape({
            name: side === 1 ? "right handle" : "left handle",
            kind: "torus",
            tint: deskSwatches.gold,
            at: [side * 0.03, 0.09, 0],
            radius: 0.01,
            tube: 0.0025,
          }),
        ),
      ];
    case "globe":
      return [
        drum("stand", "metal-dark", [0, 0, 0], [0, 0.012, 0], [0.03, 0.035]),
        stick("axis", "metal-dark", [0, 0.012, 0], [0, 0.03, 0], 0.004),
        mascotShape({
          name: "globe",
          kind: "ellipsoid",
          tint: "state-info",
          at: [0, 0.075, 0],
          radii: [0.042, 0.042, 0.042],
        }),
        mascotShape({
          name: "meridian",
          kind: "torus",
          tint: "metal-light",
          at: [0, 0.075, 0],
          rotation: [0, Math.PI / 2, 0.4],
          radius: 0.046,
          tube: 0.002,
          arc: 0.5,
        }),
      ];
  }
}
