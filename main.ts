// "The Sofa Exploded. I Was Elsewhere."
//
// A golden retriever holds a press conference from the exact centre of a
// cushion-stuffing detonation. Sunlight rakes in from the left like an
// interrogation lamp, fluff still hangs in the air, one puff rides on his
// head, and his eyes are pointed firmly at anything except the evidence.
//
// Rendering notes:
//   * Node.js standard library only — no dependencies, no network.
//   * Scene is painted into a 2048x2048 supersampled buffer, box-filtered
//     down to the final 1024x1024, then wrapped in a hand-built PNG
//     (zlib deflate + CRC32 chunks).
//   * Every scatter uses a seeded generator, so the output bytes are
//     identical on every run.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const CANVAS = 1024; // final image edge, in pixels
const SCALE = 2; // supersampling factor for anti-aliasing
const BYTE_LIMIT = 1_048_576; // 1 MiB submission cap

type Colour = readonly [number, number, number];
type Pt = readonly [number, number];

/** Small deterministic generator (xorshift32) for fluff scatter. */
class Scatter {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  /** Next value in [0, 1). */
  next(): number {
    let s = this.state;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.state = s >>> 0;
    return this.state / 4294967296;
  }
  between(lo: number, hi: number): number {
    return lo + this.next() * (hi - lo);
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
}

/**
 * A tiny painter's canvas. All public coordinates live in final-image
 * space (0..1024); internally everything is multiplied by SCALE.
 */
class Painter {
  readonly edge = CANVAS * SCALE;
  private readonly buf = new Uint8ClampedArray(this.edge * this.edge * 3);

  private dab(px: number, py: number, colour: Colour, alpha: number): void {
    if (px < 0 || py < 0 || px >= this.edge || py >= this.edge) return;
    const at = (py * this.edge + px) * 3;
    this.buf[at] += (colour[0] - this.buf[at]) * alpha;
    this.buf[at + 1] += (colour[1] - this.buf[at + 1]) * alpha;
    this.buf[at + 2] += (colour[2] - this.buf[at + 2]) * alpha;
  }

  /** Vertical two-stop gradient across a horizontal band. */
  wash(yTop: number, yBottom: number, top: Colour, bottom: Colour): void {
    const y0 = Math.max(0, Math.floor(yTop * SCALE));
    const y1 = Math.min(this.edge, Math.ceil(yBottom * SCALE));
    for (let y = y0; y < y1; y++) {
      const t = (y / SCALE - yTop) / (yBottom - yTop);
      const row: Colour = [
        top[0] + (bottom[0] - top[0]) * t,
        top[1] + (bottom[1] - top[1]) * t,
        top[2] + (bottom[2] - top[2]) * t,
      ];
      for (let x = 0; x < this.edge; x++) this.dab(x, y, row, 1);
    }
  }

  block(x0: number, y0: number, x1: number, y1: number, colour: Colour, alpha = 1): void {
    const xa = Math.max(0, Math.floor(x0 * SCALE));
    const xb = Math.min(this.edge, Math.ceil(x1 * SCALE));
    const ya = Math.max(0, Math.floor(y0 * SCALE));
    const yb = Math.min(this.edge, Math.ceil(y1 * SCALE));
    for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) this.dab(x, y, colour, alpha);
  }

  disc(cx: number, cy: number, rx: number, ry: number, colour: Colour, alpha = 1, tilt = 0): void {
    const cos = Math.cos(tilt);
    const sin = Math.sin(tilt);
    const reach = Math.hypot(rx, ry) + 2;
    const xa = Math.floor((cx - reach) * SCALE);
    const xb = Math.ceil((cx + reach) * SCALE);
    const ya = Math.floor((cy - reach) * SCALE);
    const yb = Math.ceil((cy + reach) * SCALE);
    for (let y = ya; y < yb; y++) {
      for (let x = xa; x < xb; x++) {
        const dx = x / SCALE - cx;
        const dy = y / SCALE - cy;
        const u = (dx * cos + dy * sin) / rx;
        const v = (dy * cos - dx * sin) / ry;
        if (u * u + v * v <= 1) this.dab(x, y, colour, alpha);
      }
    }
  }

  shape(points: readonly Pt[], colour: Colour, alpha = 1): void {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const xa = Math.floor(Math.min(...xs) * SCALE);
    const xb = Math.ceil(Math.max(...xs) * SCALE);
    const ya = Math.floor(Math.min(...ys) * SCALE);
    const yb = Math.ceil(Math.max(...ys) * SCALE);
    for (let y = ya; y < yb; y++) {
      for (let x = xa; x < xb; x++) {
        const fx = x / SCALE;
        const fy = y / SCALE;
        let inside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
          const [xi, yi] = points[i];
          const [xj, yj] = points[j];
          if (yi > fy !== yj > fy && fx < ((xj - xi) * (fy - yi)) / (yj - yi) + xi) {
            inside = !inside;
          }
        }
        if (inside) this.dab(x, y, colour, alpha);
      }
    }
  }

  /** Round-capped line segment. */
  stroke(from: Pt, to: Pt, width: number, colour: Colour, alpha = 1): void {
    const radius = width / 2;
    const vx = to[0] - from[0];
    const vy = to[1] - from[1];
    const len2 = vx * vx + vy * vy || 1;
    const xa = Math.floor((Math.min(from[0], to[0]) - radius - 2) * SCALE);
    const xb = Math.ceil((Math.max(from[0], to[0]) + radius + 2) * SCALE);
    const ya = Math.floor((Math.min(from[1], to[1]) - radius - 2) * SCALE);
    const yb = Math.ceil((Math.max(from[1], to[1]) + radius + 2) * SCALE);
    for (let y = ya; y < yb; y++) {
      for (let x = xa; x < xb; x++) {
        const fx = x / SCALE;
        const fy = y / SCALE;
        const t = Math.max(0, Math.min(1, ((fx - from[0]) * vx + (fy - from[1]) * vy) / len2));
        const ex = fx - (from[0] + t * vx);
        const ey = fy - (from[1] + t * vy);
        if (ex * ex + ey * ey <= radius * radius) this.dab(x, y, colour, alpha);
      }
    }
  }

  /** Elliptical arc, drawn as a chain of short strokes. */
  arc(
    cx: number, cy: number, rx: number, ry: number,
    fromAngle: number, toAngle: number,
    width: number, colour: Colour, alpha = 1,
  ): void {
    const steps = 80;
    let previous: Pt = [cx + rx * Math.cos(fromAngle), cy + ry * Math.sin(fromAngle)];
    for (let i = 1; i <= steps; i++) {
      const t = fromAngle + ((toAngle - fromAngle) * i) / steps;
      const point: Pt = [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
      this.stroke(previous, point, width, colour, alpha);
      previous = point;
    }
  }

  /** Darken the corners so the eye lands on the suspect. */
  vignette(strength: number): void {
    const centre = CANVAS / 2;
    for (let y = 0; y < this.edge; y++) {
      for (let x = 0; x < this.edge; x++) {
        const dx = x / SCALE - centre;
        const dy = y / SCALE - centre;
        const d = Math.hypot(dx, dy) / (CANVAS * 0.72);
        if (d > 0.55) this.dab(x, y, [58, 34, 18], Math.min(1, (d - 0.55) * strength));
      }
    }
  }

  /** Box-filter the supersampled buffer down to final size, PNG-ready rows. */
  downsampledRows(): Buffer {
    const stride = CANVAS * 3 + 1;
    const rows = Buffer.alloc(CANVAS * stride);
    for (let y = 0; y < CANVAS; y++) {
      rows[y * stride] = 0; // PNG filter type: none
      for (let x = 0; x < CANVAS; x++) {
        for (let channel = 0; channel < 3; channel++) {
          let total = 0;
          for (let dy = 0; dy < SCALE; dy++) {
            for (let dx = 0; dx < SCALE; dx++) {
              total += this.buf[((y * SCALE + dy) * this.edge + x * SCALE + dx) * 3 + channel];
            }
          }
          rows[y * stride + 1 + x * 3 + channel] = Math.round(total / (SCALE * SCALE));
        }
      }
    }
    return rows;
  }
}

// ---------------------------------------------------------------- palette
const PAL = {
  wallTop: [250, 236, 205] as Colour,
  wallBase: [240, 214, 168] as Colour,
  floorTop: [182, 126, 78] as Colour,
  floorBase: [138, 86, 48] as Colour,
  skirting: [152, 106, 64] as Colour,
  sofa: [42, 124, 120] as Colour,
  sofaShade: [28, 90, 88] as Colour,
  sofaLit: [72, 154, 146] as Colour,
  pillowRust: [228, 120, 82] as Colour,
  pillowRustShade: [190, 92, 60] as Colour,
  pillowGold: [242, 186, 90] as Colour,
  pillowGoldShade: [206, 150, 62] as Colour,
  stuffing: [255, 252, 243] as Colour,
  stuffingShade: [230, 219, 200] as Colour,
  fur: [224, 166, 84] as Colour,
  furShade: [188, 126, 52] as Colour,
  furLit: [248, 209, 145] as Colour,
  cream: [254, 242, 219] as Colour,
  ink: [72, 46, 27] as Colour,
  collarRed: [198, 62, 62] as Colour,
  brass: [251, 200, 80] as Colour,
  tongue: [242, 140, 152] as Colour,
  wood: [122, 80, 46] as Colour,
  rug: [172, 74, 70] as Colour,
  rugTrim: [240, 206, 150] as Colour,
} as const;

const art = new Painter();
const scatter = new Scatter(0x5eed_1225);

/** One cloud of escaped cushion stuffing: shaded base, lit crown. */
function stuffingCloud(cx: number, cy: number, radius: number, alpha = 1): void {
  art.disc(cx, cy + radius * 0.22, radius, radius * 0.7, PAL.stuffingShade, alpha);
  art.disc(cx - radius * 0.48, cy, radius * 0.6, radius * 0.54, PAL.stuffing, alpha);
  art.disc(cx + radius * 0.48, cy - radius * 0.1, radius * 0.64, radius * 0.56, PAL.stuffing, alpha);
  art.disc(cx, cy - radius * 0.34, radius * 0.68, radius * 0.58, PAL.stuffing, alpha);
  art.disc(cx - radius * 0.18, cy - radius * 0.46, radius * 0.32, radius * 0.24, [255, 255, 255], alpha);
}

// ---------------------------------------------------------------- the room
function paintRoom(): void {
  art.wash(0, 658, PAL.wallTop, PAL.wallBase);
  art.wash(658, CANVAS, PAL.floorTop, PAL.floorBase);
  art.block(0, 650, CANVAS, 666, PAL.skirting);
  for (const y of [744, 830, 916, 980]) art.block(0, y, CANVAS, y + 5, [102, 62, 33], 0.18);

  // Window glow at upper left; the shaft lands across the sofa like a
  // spotlight that has already reached its conclusion.
  art.block(48, 40, 252, 330, PAL.wood);
  art.block(64, 56, 236, 314, [214, 236, 238]);
  art.block(142, 56, 158, 314, PAL.wood);
  art.block(64, 176, 236, 192, PAL.wood);
  art.disc(104, 112, 30, 30, [252, 216, 98], 0.95);
  art.shape([[64, 314], [236, 314], [760, 700], [330, 700]], [255, 242, 198], 0.13);

  // Picture frame knocked crooked by the blast. Not his fault, obviously.
  art.shape([[330, 92], [520, 70], [534, 238], [344, 262]], PAL.wood);
  art.shape([[350, 112], [502, 94], [512, 220], [360, 240]], [198, 228, 226]);
  art.disc(478, 138, 24, 24, [250, 198, 80], 0.95);
  art.shape([[360, 240], [428, 168], [472, 208], [512, 220]], [110, 170, 112]);

  // Wall clock stopped at the minute of the incident.
  art.disc(862, 172, 76, 76, PAL.wood);
  art.disc(862, 172, 64, 64, [255, 248, 232]);
  for (let i = 0; i < 12; i++) {
    const t = (i / 12) * Math.PI * 2;
    art.stroke(
      [862 + 51 * Math.cos(t), 172 + 51 * Math.sin(t)],
      [862 + 58 * Math.cos(t), 172 + 58 * Math.sin(t)],
      5, PAL.ink, 0.8,
    );
  }
  art.stroke([862, 172], [862, 128], 8, PAL.ink);
  art.stroke([862, 172], [898, 194], 8, PAL.ink);
  art.disc(862, 172, 8, 8, [202, 70, 60]);

  // Rug under the scene of the crime.
  art.disc(512, 918, 452, 96, PAL.rug);
  art.disc(512, 918, 414, 80, PAL.rugTrim, 0.85);
  art.disc(512, 918, 382, 68, PAL.rug);
}

// ---------------------------------------------------------------- the sofa
function paintSofa(): void {
  art.disc(512, 888, 472, 72, [92, 54, 28], 0.3); // contact shadow

  // Backrest with a lit top edge.
  art.block(126, 332, 898, 642, PAL.sofaShade);
  art.disc(512, 338, 386, 74, PAL.sofa);
  art.block(126, 338, 898, 622, PAL.sofa);
  art.disc(512, 342, 386, 64, PAL.sofaLit, 0.5);
  for (const x of [330, 512, 694]) art.stroke([x, 374], [x, 602], 7, PAL.sofaShade, 0.7);

  // Arms.
  for (const side of [-1, 1] as const) {
    const cx = 512 + side * 364;
    art.disc(cx, 562, 88, 170, PAL.sofaShade);
    art.disc(cx + side * 8, 550, 80, 160, PAL.sofa);
    art.disc(cx + side * 6, 422, 72, 52, PAL.sofaLit, 0.8);
  }

  // Seat cushions and base.
  art.block(194, 606, 830, 808, PAL.sofaShade);
  art.disc(352, 664, 170, 66, PAL.sofaLit);
  art.disc(672, 664, 170, 66, PAL.sofaLit);
  art.block(194, 702, 830, 814, PAL.sofa);
  art.stroke([512, 718], [512, 802], 7, PAL.sofaShade, 0.7);
  art.block(226, 812, 262, 874, [96, 60, 34]);
  art.block(762, 812, 798, 874, [96, 60, 34]);
}

/** A throw pillow that has seen things. Stuffing erupts from a jagged rip. */
function paintRuinedPillow(cx: number, cy: number, face: Colour, shade: Colour, tilt: number): void {
  art.disc(cx, cy, 120, 106, shade, 1, tilt);
  art.disc(cx, cy - 6, 114, 100, face, 1, tilt);
  art.shape(
    [
      [cx - 54, cy - 32], [cx - 18, cy - 60], [cx + 6, cy - 28], [cx + 42, cy - 54],
      [cx + 56, cy - 8], [cx + 22, cy + 14], [cx + 40, cy + 50], [cx - 4, cy + 36],
      [cx - 32, cy + 58], [cx - 48, cy + 16], [cx - 68, cy + 4],
    ],
    [68, 42, 32],
  );
  // Keep the eruption smaller than the rip so the torn fabric stays
  // readable — the pillow has to look destroyed, not just cloudy.
  stuffingCloud(cx - 10, cy - 44, 42);
  stuffingCloud(cx + 44, cy + 14, 36);
  stuffingCloud(cx - 50, cy + 30, 33);
  stuffingCloud(cx + 8, cy - 88, 32);
}

// ---------------------------------------------------------------- the dog
function paintRetriever(): void {
  // Tail sweeping the seat, innocently gathering evidence as it goes.
  art.arc(644, 744, 152, 54, Math.PI * -0.16, Math.PI * 0.56, 54, PAL.fur);
  art.arc(644, 744, 152, 54, Math.PI * 0.18, Math.PI * 0.56, 42, PAL.furLit, 0.8);
  stuffingCloud(788, 744, 31);

  // Haunches and barrel body, chest out with unearned dignity.
  art.disc(390, 692, 98, 110, PAL.fur, 1, 0.3);
  art.disc(634, 692, 98, 110, PAL.fur, 1, -0.3);
  art.disc(512, 620, 170, 198, PAL.furShade, 0.45);
  art.disc(512, 612, 164, 192, PAL.fur);
  art.disc(512, 658, 106, 144, PAL.cream);

  // Front legs planted together like a good boy at a press conference.
  art.stroke([456, 664], [450, 798], 64, PAL.fur);
  art.stroke([568, 664], [574, 798], 64, PAL.fur);
  art.disc(448, 808, 57, 30, PAL.furLit);
  art.disc(576, 808, 57, 30, PAL.furLit);
  for (const x of [426, 448, 470, 554, 576, 598]) {
    art.stroke([x, 790], [x, 816], 5, PAL.furShade, 0.85);
  }
  art.disc(346, 798, 63, 32, PAL.furLit, 1, 0.25);
  art.disc(678, 798, 63, 32, PAL.furLit, 1, -0.25);
  // Soft shadow seams so front legs read separately from the haunches.
  art.arc(448, 726, 52, 96, Math.PI * 0.55, Math.PI * 1.45, 9, PAL.furShade, 0.45);
  art.arc(576, 726, 52, 96, Math.PI * -0.45, Math.PI * 0.45, 9, PAL.furShade, 0.45);

  // Chest ruff — his own fluff, legally distinct from the evidence.
  for (const [x, y] of [[474, 580], [512, 608], [550, 580], [492, 642], [532, 642]] as const) {
    art.shape([[x - 21, y], [x + 21, y], [x, y + 42]], PAL.cream, 0.9);
  }

  // Collar and a very innocent brass tag.
  art.arc(512, 478, 106, 64, Math.PI * 0.12, Math.PI * 0.88, 30, PAL.collarRed);
  art.disc(512, 550, 25, 25, PAL.brass);
  art.disc(512, 550, 15, 15, [233, 169, 45]);

  // Ears first, behind the skull, then the head held high.
  art.disc(386, 374, 64, 130, PAL.furShade, 1, 0.28);
  art.disc(638, 374, 64, 130, PAL.furShade, 1, -0.28);
  art.disc(394, 382, 43, 102, PAL.fur, 1, 0.28);
  art.disc(630, 382, 43, 102, PAL.fur, 1, -0.28);
  art.disc(512, 388, 154, 142, PAL.furShade, 0.4);
  art.disc(512, 382, 148, 136, PAL.fur);
  art.disc(512, 306, 106, 62, PAL.furLit, 0.75); // forehead sheen

  // Muzzle, nose, rehearsed smile, unbothered tongue.
  art.disc(512, 460, 90, 65, PAL.cream);
  art.disc(512, 426, 59, 41, PAL.furLit);
  art.disc(512, 432, 35, 26, [52, 36, 30]);
  art.disc(499, 423, 11, 7, [255, 255, 255], 0.55, -0.4);
  art.arc(477, 472, 37, 27, Math.PI * 0.08, Math.PI * 0.92, 7, PAL.ink, 0.9);
  art.arc(547, 472, 37, 27, Math.PI * 0.08, Math.PI * 0.92, 7, PAL.ink, 0.9);
  art.stroke([512, 454], [512, 474], 6, PAL.ink, 0.8);
  art.disc(512, 510, 31, 39, PAL.tongue);
  art.stroke([512, 484], [512, 534], 5, [206, 104, 120], 0.9);

  // The side-eye: pupils parked as far from the pillows as anatomy allows.
  for (const cx of [446, 578]) {
    art.disc(cx, 372, 31, 35, [255, 255, 255]);
    art.disc(cx + 14, 369, 16, 21, [70, 44, 26]);
    art.disc(cx + 16, 370, 8, 12, [26, 18, 14]);
    art.disc(cx + 8, 359, 6, 6, [255, 255, 255]);
    art.arc(cx, 368, 33, 37, Math.PI * 1.1, Math.PI * 1.9, 7, PAL.ink, 0.85);
  }
  // Raised brows: "who, me?"
  art.arc(446, 315, 39, 22, Math.PI * 1.12, Math.PI * 1.88, 10, PAL.furShade, 0.95);
  art.arc(578, 315, 39, 22, Math.PI * 1.12, Math.PI * 1.88, 10, PAL.furShade, 0.95);
  // Post-cardio blush, denied.
  art.disc(402, 446, 33, 17, [244, 150, 140], 0.45, -0.2);
  art.disc(622, 446, 33, 17, [244, 150, 140], 0.45, 0.2);

  // One incriminating puff balanced on his head; one stuck to his nose.
  // He has noticed neither. Tremendous discipline.
  // A single guilty sweat drop escaping by his ear, despite the smile.
  art.disc(330, 330, 11, 17, [150, 200, 230], 0.9, 0.35);
  art.disc(326, 322, 4, 6, [255, 255, 255], 0.8, 0.35);
  stuffingCloud(512, 236, 41);
  stuffingCloud(568, 260, 25);
  stuffingCloud(554, 424, 17);
}

// ------------------------------------------------------------- the fallout
function paintFallout(): void {
  // Airborne stuffing, frozen mid-denial in a ring around ground zero.
  for (let i = 0; i < 48; i++) {
    const angle = scatter.next() * Math.PI * 2;
    const distance = scatter.between(195, 500);
    const x = 512 + Math.cos(angle) * distance * 1.24;
    const y = 468 + Math.sin(angle) * distance * 0.8;
    if (x < 32 || x > 992 || y < 42 || y > 702) continue;
    // Keep the suspect's face clear: the side-eye is the whole joke, so
    // no airborne stuffing may drift across his expression.
    if (x > 348 && x < 676 && y > 226 && y < 552) continue;
    stuffingCloud(x, y, scatter.between(13, 40), 0.92);
  }
  // Single drifting feathers catching the window light.
  for (let i = 0; i < 28; i++) {
    art.disc(
      scatter.between(60, 964),
      scatter.between(70, 630),
      scatter.between(15, 29),
      scatter.between(6, 10),
      PAL.stuffing,
      0.85,
      scatter.next() * Math.PI,
    );
  }
  // Drifts that have already landed on the rug.
  const drifts: ReadonlyArray<readonly [number, number, number]> = [
    [208, 918, 63], [358, 954, 75], [542, 930, 59], [702, 958, 79],
    [850, 920, 61], [450, 894, 45], [642, 890, 43],
  ];
  for (const [x, y, r] of drifts) stuffingCloud(x, y, r);
  for (let i = 0; i < 18; i++) {
    stuffingCloud(scatter.between(70, 954), scatter.between(856, 986), scatter.between(14, 37), 0.95);
  }
  // Exhibit A: a scrap of rust pillow fabric, still wearing its stuffing.
  art.shape([[284, 886], [354, 874], [368, 910], [298, 924]], PAL.pillowRust);
  art.shape([[298, 892], [340, 886], [346, 904], [306, 910]], PAL.stuffing);
  // Paw prints pressed into the rug fluff, leading away from the sofa
  // and then — suspiciously — straight back to where he is sitting.
  for (const [x, y, tilt] of [[300, 968, 0.4], [392, 940, 0.25], [486, 962, 0.1]] as const) {
    art.disc(x, y, 20, 14, PAL.stuffingShade, 0.9, tilt);
    for (const ox of [-18, -6, 6, 18]) {
      art.disc(x + ox, y - 18, 6, 8, PAL.stuffingShade, 0.9, tilt);
    }
  }
  // The squeaky duck, sole witness, saying nothing.
  art.disc(876, 928, 34, 26, [250, 204, 72]);
  art.disc(902, 906, 19, 19, [250, 204, 72]);
  art.shape([[916, 902], [942, 910], [916, 920]], [238, 140, 60]);
  art.disc(906, 902, 4, 4, PAL.ink);
}

// ------------------------------------------------------------------- PNG
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([header, body, trailer]);
}

function encodePng(rows: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(CANVAS, 0);
  ihdr.writeUInt32BE(CANVAS, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(rows, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ main
paintRoom();
paintSofa();
paintRuinedPillow(258, 548, PAL.pillowRust, PAL.pillowRustShade, -0.16);
paintRuinedPillow(766, 548, PAL.pillowGold, PAL.pillowGoldShade, 0.14);
stuffingCloud(392, 702, 47);
stuffingCloud(638, 708, 51);
stuffingCloud(314, 670, 37);
stuffingCloud(714, 666, 39);
paintRetriever();
paintFallout();
art.vignette(0.55);

const png = encodePng(art.downsampledRows());
mkdirSync(OUTPUT_DIR, { recursive: true });
const destination = join(OUTPUT_DIR, "entry.png");
writeFileSync(destination, png);
console.log(`wrote ${destination} (${CANVAS}x${CANVAS}, ${png.length} bytes)`);
if (png.length > BYTE_LIMIT) {
  throw new Error(`PNG too large: ${png.length} bytes (limit ${BYTE_LIMIT})`);
}
