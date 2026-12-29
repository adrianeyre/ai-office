import {
  bodyShapes,
  outfitStyles,
  presentations,
  randomAvatar,
  seededRandom,
  type Avatar,
} from "@ai-office/shared/avatar";
import { describe, expect, it } from "vitest";

import { avatarShapes } from "./avatar-parts.ts";
import { avatarRig } from "./avatar-rig.ts";
import { curveThrough, shell, stackOf, wrap } from "./avatar-surfaces.ts";

const base = randomAvatar(seededRandom("outfits"));

const wearing = (style: Avatar["outfit"]["style"], change = {}): Avatar => ({
  ...base,
  ...change,
  outfit: { ...base.outfit, style },
});

const names = (avatar: Avatar) =>
  avatarShapes(avatar, avatarRig(avatar)).map(({ name }) => name);

describe("the wardrobe", () => {
  it("has the ten formal, casual and work outfits beside the first seven", () => {
    expect(outfitStyles).toHaveLength(17);
    expect(outfitStyles).toEqual(
      expect.arrayContaining([
        "suit",
        "polo",
        "turtleneck",
        "cardigan",
        "waistcoat",
        "varsity-jacket",
        "biker-jacket",
        "tracksuit",
        "lab-coat",
        "blouse-and-skirt",
      ]),
    );
  });

  it.each(outfitStyles)("dresses every body in the %s, whole", (style) => {
    for (const bodyShape of bodyShapes) {
      for (const presentation of presentations) {
        const avatar = wearing(style, { bodyShape, presentation });
        const shapes = avatarShapes(avatar, avatarRig(avatar));
        // Two hands and two shoes, whatever is worn between them.
        for (const side of ["left", "right"]) {
          expect(
            shapes.some(({ name }) => name === `${side} hand`),
            style,
          ).toBe(true);
          expect(
            shapes.some(
              ({ name }) => name.startsWith(side) && name.includes("shoe"),
            ),
            style,
          ).toBe(true);
        }
        for (const shape of shapes) {
          if (shape.kind !== "surface") {
            continue;
          }
          for (const [u, v] of [
            [0, 0],
            [0.5, 0.5],
            [1, 1],
          ] as const) {
            const point = shape.point(u, v, shape.across, shape.along);
            expect(point.every(Number.isFinite), shape.name).toBe(true);
          }
        }
      }
    }
  });

  it("gives an outfit the parts that tell it from the others", () => {
    expect(names(wearing("suit"))).toEqual(
      expect.arrayContaining(["left lapel"]),
    );
    expect(names(wearing("tracksuit"))).toEqual(
      expect.arrayContaining(["tracksuit top"]),
    );
    expect(names(wearing("lab-coat")).join()).toContain("coat");
    expect(names(wearing("blouse-and-skirt")).join()).toContain("skirt");
    // A skirt shows the legs; trousers do not.
    expect(names(wearing("blouse-and-skirt"))).toContain("left bare leg");
    expect(names(wearing("suit"))).not.toContain("left bare leg");
  });
});

describe("the surfaces garments are cut from", () => {
  const drum = stackOf([
    { y: 0, width: 1, front: 1, back: 1 },
    { y: 1, width: 1, front: 1, back: 1 },
  ]);

  it("keeps a curve between the points it goes through", () => {
    const curve = curveThrough([0, 1, 2], [0, 1, 1]);
    expect(curve(0)).toBe(0);
    expect(curve(1)).toBe(1);
    // No overshoot where it levels off.
    for (let at = 0; at <= 2; at += 0.05) {
      expect(curve(at)).toBeLessThanOrEqual(1 + 1e-9);
      expect(curve(at)).toBeGreaterThanOrEqual(-1e-9);
    }
  });

  it("turns a hem under only when there are rows to spare for it", () => {
    const sleeve = wrap(drum, { hem: 0.1 });
    // Six rows: the last two go in and under.
    const [x, , z] = sleeve(0.5, 1, 8, 6);
    expect(Math.hypot(x, z)).toBeLessThan(1);
    // Two rows, far off: straight down to its edge.
    const [across, y, ahead] = sleeve(0.5, 1, 8, 2);
    expect(Math.hypot(across, ahead)).toBeCloseTo(1, 6);
    expect(y).toBeCloseTo(0, 6);
  });

  it("leaves an open-fronted garment open by its gap", () => {
    const coat = shell(drum, { top: () => 1, bottom: () => 0, gap: () => 0.3 });
    expect(Math.abs(coat(1 / 20, 0.5, 20, 6)[0])).toBeCloseTo(0.3, 2);
    expect(Math.abs(coat(19 / 20, 0.5, 20, 6)[0])).toBeCloseTo(0.3, 2);
  });
});
