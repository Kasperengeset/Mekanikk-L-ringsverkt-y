/**
 * Tverrsnittsdata for sammensatte tverrsnitt: areal, arealsenter, annet arealmoment (Steiner), produkt-
 * moment, hovedakser og motstandsmoment. Deterministisk; LLM-en beskriver bare delene med mål.
 *
 * Akser som i kurset: y vannrett og z loddrett i tverrsnittets plan. Iy = ∫ z² dA (bøyning om y-aksen),
 * Iz = ∫ y² dA. Alle tall i oppgavens lengdeenhet (A i enhet², I i enhet⁴).
 *
 * Hver del gjøres om til et polygon (sirkler og hulkiler med mange hjørner, eksakte formler for sirkler),
 * og summeres med fortegn (hull trekkes fra). Polygonformlene er eksakte for rette kanter.
 */
import { z } from "zod";
import { PROFILES, normalizeProfileName } from "./sections.js";

const Num = z.number().refine(Number.isFinite, { error: "Må være et endelig tall." });
const Pos = Num.refine((v) => v > 0, { error: "Må være større enn null." });
const Pt = z.strictObject({ y: Num, z: Num });

export const SectionPart = z.discriminatedUnion("shape", [
  z.strictObject({
    shape: z.literal("rect"),
    b: Pos.describe("Bredde (langs y)."),
    h: Pos.describe("Høyde (langs z)."),
    y: Num.default(0).describe("y-koordinat til rektangelets midtpunkt."),
    z: Num.describe("z-koordinat til rektangelets midtpunkt (f.eks. underkant + h/2)."),
    angle_deg: Num.default(0).describe("Rotasjon mot klokka om midtpunktet. 45 for et kvadrat stående på hjørnet."),
    hole: z.boolean().default(false).describe("true for en utsparing som trekkes fra."),
  }),
  z.strictObject({
    shape: z.literal("polygon"),
    points: z.array(Pt).min(3).describe("Hjørnene i rekkefølge (med eller mot klokka), f.eks. en trekant."),
    hole: z.boolean().default(false),
  }),
  z.strictObject({
    shape: z.literal("circle"),
    D: Pos.describe("Ytre diameter."),
    t: Pos.optional().describe("Veggtykkelse for rør. Utelates for massivt sirkulært tverrsnitt."),
    y: Num.default(0),
    z: Num.describe("z-koordinat til sentrum."),
    hole: z.boolean().default(false),
  }),
  z.strictObject({
    shape: z.literal("fillet"),
    r: Pos.describe("Radius til hulkilen (den buede overgangen mellom f.eks. flens og steg)."),
    y: Num.describe("y-koordinat til hjørnet der de to rette kantene møtes."),
    z: Num.describe("z-koordinat til hjørnet."),
    toward_y: z.union([z.literal(1), z.literal(-1)]).describe("Hulkilen ligger på +y-siden (1) eller −y-siden (−1) av hjørnet."),
    toward_z: z.union([z.literal(1), z.literal(-1)]).describe("Hulkilen ligger på +z-siden (1) eller −z-siden (−1) av hjørnet."),
  }),
  z.strictObject({
    shape: z.literal("profile"),
    name: z.string().min(1).describe("Profilnavn fra formelarket, f.eks. 'IPE300'. Tabellverdiene brukes (mm)."),
    y: Num.default(0).describe("y til profilets arealsenter (mm)."),
    z: Num.default(0).describe("z til profilets arealsenter (mm)."),
    axis: z.enum(["strong", "weak"]).default("strong").describe("strong: steget står loddrett (vanlig bjelke)."),
  }),
]);
export type SectionPart = z.infer<typeof SectionPart>;

export const SectionInput = z.strictObject({
  unit: z.enum(["mm", "cm", "m"]).describe("Lengdeenheten målene står i. Profiler fra tabellen krever mm."),
  parts: z.array(SectionPart).min(1).describe("Delene tverrsnittet er satt sammen av. Hull og utsparinger med hole: true."),
});
export type SectionInput = z.infer<typeof SectionInput>;

export interface PartResult {
  index: number;
  shape: string;
  A: number;
  yc: number;
  zc: number;
  /** Om delens eget arealsenter. */
  Iy0: number;
  Iz0: number;
  /** Steiner-bidraget A·d² om hele tverrsnittets arealsenter. */
  steiner_y: number;
  steiner_z: number;
}

export interface SectionResult {
  unit: string;
  A: number;
  /** Arealsenteret i samme koordinater som delene. */
  yc: number;
  zc: number;
  /** Om arealsenteret. */
  Iy: number;
  Iz: number;
  Iyz: number;
  /** Hovedarealmomenter og vinkelen (grader mot klokka fra y) til aksen for I1. */
  I1: number;
  I2: number;
  principal_angle_deg: number;
  /** Ytterfibrene målt fra arealsenteret. */
  z_top: number;
  z_bottom: number;
  y_right: number;
  y_left: number;
  /** Motstandsmomenter W = I / avstand til ytterfiber. */
  Wy_top: number;
  Wy_bottom: number;
  Wz_right: number;
  Wz_left: number;
  /** Polart arealmoment Ip = Iy + Iz om arealsenteret. */
  Ip: number;
  parts: PartResult[];
}

interface Poly {
  pts: { y: number; z: number }[];
  sign: 1 | -1;
}

const ARC = 720;

function circlePts(yc: number, zc: number, R: number): { y: number; z: number }[] {
  return Array.from({ length: ARC }, (_, k) => {
    const a = (2 * Math.PI * k) / ARC;
    return { y: yc + R * Math.cos(a), z: zc + R * Math.sin(a) };
  });
}

/** Polygonets areal, førstemomenter og andremomenter om origo (y, z), med fortegn etter omløpsretning normalisert. */
function polyMoments(pts: { y: number; z: number }[]) {
  let A = 0;
  let Sy = 0; // ∫ z dA
  let Sz = 0; // ∫ y dA
  let Iyy = 0; // ∫ z² dA
  let Izz = 0; // ∫ y² dA
  let Iyz = 0; // ∫ y z dA
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k]!;
    const b = pts[(k + 1) % pts.length]!;
    const c = a.y * b.z - b.y * a.z;
    A += c / 2;
    Sz += ((a.y + b.y) * c) / 6;
    Sy += ((a.z + b.z) * c) / 6;
    Iyy += ((a.z * a.z + a.z * b.z + b.z * b.z) * c) / 12;
    Izz += ((a.y * a.y + a.y * b.y + b.y * b.y) * c) / 12;
    Iyz += ((a.y * b.z + 2 * a.y * a.z + 2 * b.y * b.z + b.y * a.z) * c) / 24;
  }
  const s = A < 0 ? -1 : 1;
  return { A: s * A, Sy: s * Sy, Sz: s * Sz, Iyy: s * Iyy, Izz: s * Izz, Iyz: s * Iyz };
}

function partPolys(part: SectionPart): Poly[] {
  switch (part.shape) {
    case "rect": {
      const a = (part.angle_deg * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const corners = [
        [-part.b / 2, -part.h / 2],
        [part.b / 2, -part.h / 2],
        [part.b / 2, part.h / 2],
        [-part.b / 2, part.h / 2],
      ] as const;
      return [{ pts: corners.map(([u, v]) => ({ y: part.y + c * u - s * v, z: part.z + s * u + c * v })), sign: 1 }];
    }
    case "polygon":
      return [{ pts: part.points, sign: 1 }];
    case "circle": {
      // Hull håndteres av delens fortegn (sign i sectionProperties); her bare røret: ytre minus indre.
      const out: Poly[] = [{ pts: circlePts(part.y, part.z, part.D / 2), sign: 1 }];
      if (part.t !== undefined && part.t < part.D / 2) out.push({ pts: circlePts(part.y, part.z, part.D / 2 - part.t), sign: -1 });
      return out;
    }
    case "fillet": {
      // Kvadratet r×r i hjørnet minus kvartsirkelen med sentrum i motsatt hjørne: hulkilen ligger inntil hjørnet.
      const { r, y, z: zc, toward_y: sy, toward_z: sz } = part;
      const pts = [{ y, z: zc }, { y: y + sy * r, z: zc }];
      const n = ARC / 4;
      for (let k = 0; k <= n; k++) {
        const a = (Math.PI / 2) * (k / n);
        // Fra (y + sy r, z) langs buen til (y, z + sz r), sentrum i (y + sy r, z + sz r).
        pts.push({ y: y + sy * r - sy * r * Math.sin(a), z: zc + sz * r - sz * r * Math.cos(a) });
      }
      return [{ pts, sign: 1 }];
    }
    case "profile":
      return [];
  }
}

function profileMoments(part: Extract<SectionPart, { shape: "profile" }>, unit: string) {
  const p = PROFILES[normalizeProfileName(part.name)];
  if (!p) throw new SectionError(`Ukjent profil «${part.name}». Kjente profiler er IPE80–IPE600.`);
  if (unit !== "mm") throw new SectionError("Profiler fra tabellen krever unit: mm.");
  const strong = part.axis === "strong";
  const Iy0 = strong ? p.Iy : p.Iz;
  const Iz0 = strong ? p.Iz : p.Iy;
  const halfH = (strong ? p.h : p.b) / 2;
  const halfB = (strong ? p.b : p.h) / 2;
  return { A: p.A, yc: part.y, zc: part.z, Iy0, Iz0, Iyz0: 0, ext: { zmax: part.z + halfH, zmin: part.z - halfH, ymax: part.y + halfB, ymin: part.y - halfB } };
}

export class SectionError extends Error {}

/** Tverrsnittsdata for de sammensatte delene. Kaster SectionError ved ugyldig input. */
export function sectionProperties(input: SectionInput): SectionResult {
  const parts = input.parts.map((part, index) => {
    if (part.shape === "profile") return { index, shape: part.shape, sign: 1, ...profileMoments(part, input.unit), polys: [] as Poly[] };
    const polys = partPolys(part);
    let A = 0;
    let Sy = 0;
    let Sz = 0;
    let Iyy = 0;
    let Izz = 0;
    let Iyz = 0;
    for (const poly of polys) {
      const m = polyMoments(poly.pts);
      A += poly.sign * m.A;
      Sy += poly.sign * m.Sy;
      Sz += poly.sign * m.Sz;
      Iyy += poly.sign * m.Iyy;
      Izz += poly.sign * m.Izz;
      Iyz += poly.sign * m.Iyz;
    }
    // Eksakte verdier for sirkler (polygonet er en svært god tilnærming, men dette er rene formler).
    if (part.shape === "circle") {
      const R = part.D / 2;
      const r = part.t !== undefined ? Math.max(0, R - part.t) : 0;
      const a = Math.PI * (R * R - r * r);
      const i0 = (Math.PI * (R ** 4 - r ** 4)) / 4;
      A = a;
      Sy = a * part.z;
      Sz = a * part.y;
      Iyy = i0 + a * part.z * part.z;
      Izz = i0 + a * part.y * part.y;
      Iyz = a * part.y * part.z;
    }
    const yc = Sz / A;
    const zc = Sy / A;
    const all = polys.flatMap((p) => p.pts);
    const ext = { zmax: Math.max(...all.map((p) => p.z)), zmin: Math.min(...all.map((p) => p.z)), ymax: Math.max(...all.map((p) => p.y)), ymin: Math.min(...all.map((p) => p.y)) };
    const sign = part.shape !== "fillet" && part.hole ? -1 : 1;
    return { index, shape: part.shape, sign, A, yc, zc, Iy0: Iyy - A * zc * zc, Iz0: Izz - A * yc * yc, Iyz0: Iyz - A * yc * zc, ext, polys };
  });

  const A = parts.reduce((s, p) => s + p.sign * p.A, 0);
  if (!(A > 0)) throw new SectionError("Arealet blir null eller negativt: sjekk hullene.");
  const yc = parts.reduce((s, p) => s + p.sign * p.A * p.yc, 0) / A;
  const zc = parts.reduce((s, p) => s + p.sign * p.A * p.zc, 0) / A;
  let Iy = 0;
  let Iz = 0;
  let Iyz = 0;
  const partResults: PartResult[] = parts.map((p) => {
    const dy = p.yc - yc;
    const dz = p.zc - zc;
    Iy += p.sign * (p.Iy0 + p.A * dz * dz);
    Iz += p.sign * (p.Iz0 + p.A * dy * dy);
    Iyz += p.sign * (p.Iyz0 + p.A * dy * dz);
    return { index: p.index, shape: p.shape, A: p.sign * p.A, yc: p.yc, zc: p.zc, Iy0: p.sign * p.Iy0, Iz0: p.sign * p.Iz0, steiner_y: p.sign * p.A * dz * dz, steiner_z: p.sign * p.A * dy * dy };
  });
  const solid = parts.filter((p) => p.sign > 0);
  const zmax = Math.max(...solid.map((p) => p.ext.zmax));
  const zmin = Math.min(...solid.map((p) => p.ext.zmin));
  const ymax = Math.max(...solid.map((p) => p.ext.ymax));
  const ymin = Math.min(...solid.map((p) => p.ext.ymin));
  const avg = (Iy + Iz) / 2;
  const rad = Math.hypot((Iy - Iz) / 2, Iyz);
  const angle = (0.5 * Math.atan2(-2 * Iyz, Iy - Iz) * 180) / Math.PI;
  const clean = (v: number, scale: number) => (Math.abs(v) <= 1e-9 * scale ? 0 : v);
  const Iscale = Math.max(Math.abs(Iy), Math.abs(Iz));
  return {
    unit: input.unit,
    A,
    yc: clean(yc, Math.max(1, ymax - ymin)),
    zc: clean(zc, Math.max(1, zmax - zmin)),
    Iy,
    Iz,
    Iyz: clean(Iyz, Iscale),
    I1: avg + rad,
    I2: avg - rad,
    principal_angle_deg: clean(angle, 1),
    z_top: zmax - zc,
    z_bottom: zc - zmin,
    y_right: ymax - yc,
    y_left: yc - ymin,
    Wy_top: Iy / (zmax - zc),
    Wy_bottom: Iy / (zc - zmin),
    Wz_right: Iz / (ymax - yc),
    Wz_left: Iz / (yc - ymin),
    Ip: Iy + Iz,
    parts: partResults,
  };
}
