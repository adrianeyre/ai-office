import type { PaletteToken } from "@ai-office/shared/palette";

import type { BoneName, Rig } from "./avatar-rig.ts";
import type { SurfacePoint } from "./avatar-surfaces.ts";
import type { Vec3 } from "./camera-rig.ts";
import type { Avatar } from "@ai-office/shared/avatar";

// What the character kit's parts are written in: shapes in the model's
// space at rest (avatar-rig.ts), each bound to a bone or shared between a
// few, tinted from the Avatar's colours. Data and small helpers only,
// without three.js: avatar-geometry.ts turns the shapes into one mesh.

/** The Avatar's own colours, which the kit's parts are tinted with. */
export type AvatarSlot = "skin" | "hair" | "primary" | "secondary";

/**
 * A shape's colour: one of the Avatar's, a mix of two (stubble is skin
 * and hair), a palette token, or one of the Avatar swatches (shoes, gold).
 */
export type Tint =
  | AvatarSlot
  | PaletteToken
  | { readonly mix: readonly [AvatarSlot, AvatarSlot]; readonly amount: number }
  | {
      /** One of the Avatar's, part of the way to another colour (lips). */
      readonly blend: AvatarSlot;
      readonly towards: string;
      readonly amount: number;
    }
  | { readonly swatch: string };

/**
 * How a surface catches the light. Fabric, plastic and metal are the
 * spec's surfaces; skin and hair are the Avatars' own, between them.
 */
export const avatarFinishes = {
  skin: { metalness: 0, roughness: 0.6 },
  hair: { metalness: 0, roughness: 0.75 },
  fabric: { metalness: 0, roughness: 0.95 },
  plastic: { metalness: 0, roughness: 0.5 },
  metal: { metalness: 1, roughness: 0.4 },
  /** Curly hair, without straight hair's strands. */
  curls: { metalness: 0, roughness: 0.8 },
  /** Cloths that show their own make close up: ribs, twill and hide. */
  knit: { metalness: 0, roughness: 0.98 },
  denim: { metalness: 0, roughness: 0.92 },
  leather: { metalness: 0, roughness: 0.48 },
} as const;
export type AvatarFinish = keyof typeof avatarFinishes;

/**
 * How finely an Avatar is made (the spec's LODs): LOD0 at High's count,
 * LOD1 about half, LOD2 about a quarter. Each quality setting uses the
 * finest its column allows.
 */
export type AvatarLod = 0 | 1 | 2;

/** A vertex's bones, each with its share; the shares add to one. */
export type BoneWeights = readonly (readonly [BoneName, number])[];

/**
 * How finely a shape is made: the body's large shapes, small ones (hands,
 * feet, hair masses) and tiny ones (eyes, ears, frames) with fewer sides.
 */
export type ShapeDetail = "large" | "small" | "tiny";

interface ShapeBase {
  /** What it is, for tests and for people. */
  readonly name: string;
  readonly bone: BoneName;
  readonly tint: Tint;
  readonly finish: AvatarFinish;
  readonly detail: ShapeDetail;
  /** Shared between the hips and the thigh on its side, by height. */
  readonly skirt?: boolean;
  /** Shared between bones by where a vertex is, so a joint bends smoothly. */
  readonly weights?: (point: Vec3) => BoneWeights;
  /** How light it is at a vertex (1: as tinted): creases, and what is covered. */
  readonly shade?: (point: Vec3, u: number, v: number) => number;
  /** The coarsest LOD that shows it; small trims are left out further off. */
  readonly until?: AvatarLod;
}

/** A shape about its centre `at`: scaled, then turned (Euler XYZ, radians). */
interface Placed {
  readonly at: Vec3;
  readonly rotation?: Vec3;
}

export type AvatarShape = ShapeBase &
  (
    | (Placed & {
        readonly kind: "ellipsoid";
        /** Half its width, height and depth. */
        readonly radii: Vec3;
      })
    | (Placed & {
        /**
         * The top of an ellipsoid, open below: down to `cut` of the way
         * from its top to its bottom (0.5 is a half), for hair and caps.
         */
        readonly kind: "dome";
        readonly radii: Vec3;
        readonly cut: number;
      })
    | {
        /** Rounded at both ends, from `from` to `to`, tapering from one radius to the other. */
        readonly kind: "capsule";
        readonly from: Vec3;
        readonly to: Vec3;
        readonly radii: readonly [number, number];
        /** Its depth against its width, across it (1: round). */
        readonly flatten?: number;
      }
    | {
        /** A cone cut flat at both ends, from `from` to `to`: a skirt, a pot, a cuff. */
        readonly kind: "frustum";
        readonly from: Vec3;
        readonly to: Vec3;
        readonly radii: readonly [number, number];
        readonly flatten?: number;
      }
    | (Placed & { readonly kind: "box"; readonly size: Vec3 })
    | (Placed & {
        /**
         * A ring in the x-y plane: `radius` to the middle of its tube.
         * `sides` around it makes it square (4) or round (more); `arc` of
         * a whole turn, from +x anticlockwise. `scale` stretches it.
         */
        readonly kind: "torus";
        readonly radius: number;
        readonly tube: number;
        readonly sides?: number;
        readonly arc?: number;
        readonly scale?: Vec3;
      })
    | {
        /**
         * A sculpted surface (avatar-surfaces.ts), sampled in `across` by
         * `along` steps at LOD0 and fewer at the others.
         */
        readonly kind: "surface";
        readonly point: SurfacePoint;
        readonly across: number;
        readonly along: number;
        /**
         * What it faces away from, for a patch open on every side; without
         * it, the surface is a body and faces outwards.
         */
        readonly awayFrom?: Vec3;
        /** Turned to face inwards instead: a lining. */
        readonly lining?: boolean;
      }
  );

/** A shape bound to no bone: a prop's, or a desk mascot's. */
export type UnboundShape = AvatarShape extends infer Each
  ? Each extends AvatarShape
    ? Omit<Each, "bone" | "skirt" | "weights">
    : never
  : never;

export const add = ([ax, ay, az]: Vec3, [bx, by, bz]: Vec3): Vec3 => [
  ax + bx,
  ay + by,
  az + bz,
];
export const scaled = ([x, y, z]: Vec3, by: number): Vec3 => [
  x * by,
  y * by,
  z * by,
];

export type LimbPart =
  "Shoulder" | "UpperArm" | "Forearm" | "Hand" | "Thigh" | "Shin" | "Foot";

/** Each side's limbs' bones. */
export const limbBones: Readonly<
  Record<"left" | "right", Readonly<Record<LimbPart, BoneName>>>
> = {
  left: {
    Shoulder: "leftShoulder",
    UpperArm: "leftUpperArm",
    Forearm: "leftForearm",
    Hand: "leftHand",
    Thigh: "leftThigh",
    Shin: "leftShin",
    Foot: "leftFoot",
  },
  right: {
    Shoulder: "rightShoulder",
    UpperArm: "rightUpperArm",
    Forearm: "rightForearm",
    Hand: "rightHand",
    Thigh: "rightThigh",
    Shin: "rightShin",
    Foot: "rightFoot",
  },
};

/** The two sides, left (+x) first, each with its sign and bone prefix. */
export const sides = [
  { sign: 1, side: "left" },
  { sign: -1, side: "right" },
] as const;

/** Shapes on both sides: `make` for the left (+x), then for the right. */
export const bothSides = <Each>(
  make: (sign: 1 | -1, side: "left" | "right") => Each,
): Each[] => sides.map(({ sign, side }) => make(sign, side));

/** A sculpted surface with the kit's usual settings filled in. */
export const surface = (
  shape: Omit<Extract<AvatarShape, { kind: "surface" }>, "kind" | "detail">,
): AvatarShape => ({ kind: "surface", detail: "large", ...shape });

/**
 * A change to an Avatar's shapes at render time, never saved: a seasonal
 * costume or hat, or an actor's dress. It may add shapes and drop some.
 */
export type Dress = (
  shapes: readonly AvatarShape[],
  avatar: Avatar,
  rig: Rig,
) => AvatarShape[];
