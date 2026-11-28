/**
 * Fasthetslære på formelnivå (TKT4116): aksialbelastede staver, temperatur, middelskjærspenning,
 * torsjon av sirkulære tverrsnitt, moment–krumning, skjev bøyning og elastisk linje fra et polynom.
 *
 * Enheter som i formelarket: krefter i N eller kN, lengder i mm, spenninger og moduler i MPa (N/mm²).
 * Alt regnes internt i N og mm. Hver beregning gir de størrelsene som kan avledes av det som er oppgitt,
 * og sier hva som mangler for resten (i stedet for å anta).
 */
import { z } from "zod";

const Num = z.number().refine(Number.isFinite, { error: "Må være et endelig tall." });
const Pos = Num.refine((v) => v > 0, { error: "Må være større enn null." });
const ForceUnit = z.enum(["N", "kN"]).describe("Enheten kreftene står i. Lengder er alltid mm, spenninger og moduler MPa (N/mm²).");

const Area = z
  .strictObject({
    A: Pos.optional().describe("Areal i mm², hvis oppgitt."),
    D: Pos.optional().describe("Diameter i mm (massivt sirkulært, eller ytre diameter for rør)."),
    t: Pos.optional().describe("Veggtykkelse i mm for rør."),
    b: Pos.optional().describe("Bredde i mm for rektangel."),
    h: Pos.optional().describe("Høyde i mm for rektangel."),
  })
  .describe("Tverrsnittet: A direkte, eller D (og t for rør), eller b og h.");

export const StrengthInput = z.discriminatedUnion("case", [
  z.strictObject({
    case: z.literal("axial"),
    force_unit: ForceUnit,
    P: Num.optional().describe("Aksialkraft, strekk positiv."),
    section: Area.optional(),
    L: Pos.optional().describe("Lengde (eller målelengde L0) i mm."),
    E: Pos.optional().describe("Elastisitetsmodul i MPa."),
    nu: Num.optional().describe("Tverrkontraksjonstall ν."),
    dL: Num.optional().describe("Målt forlengelse ΔL i mm (forlengelse positiv)."),
    dD: Num.optional().describe("Målt endring i diameter (eller bredde) i mm, f.eks. −0,0083."),
  }),
  z.strictObject({
    case: z.literal("thermal"),
    force_unit: ForceUnit,
    alpha: Pos.describe("Lengdeutvidelseskoeffisient αT i 1/K."),
    L: Pos.describe("Lengde i mm."),
    dT: Num.optional().describe("Temperaturendring i K (°C)."),
    E: Pos.optional().describe("E i MPa (trengs for krefter)."),
    section: Area.optional(),
    N: Num.optional().describe("Ønsket forspenningskraft (strekk) i staven etter montasje. Gir hvor mye for kort staven må lages, og oppvarmingen som trengs."),
    restrained: z.boolean().default(false).describe("true: staven er hindret i å utvide seg (gir kraft og spenning fra ΔT)."),
  }),
  z.strictObject({
    case: z.literal("shear"),
    force_unit: ForceUnit,
    V: Num.optional().describe("Skjærkraft."),
    section: Area.optional().describe("Arealet skjærkraften virker over (f.eks. akslingens tverrsnitt)."),
    planes: z.number().int().min(1).default(1).describe("Antall skjærplan (2 for dobbeltskjær)."),
    displacement: Num.optional().describe("Målt skjærforskyvning δ i mm (f.eks. mellom to plater)."),
    thickness: Pos.optional().describe("Tykkelsen δ skjer over, i mm (gir γ = δ/t)."),
    G: Pos.optional().describe("Skjærmodul i MPa."),
  }),
  z.strictObject({
    case: z.literal("torsion"),
    force_unit: ForceUnit,
    segments: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          D: Pos.describe("Ytre diameter i mm."),
          d: Num.min(0).default(0).describe("Indre diameter i mm (0 for massivt)."),
          L: Pos.optional().describe("Lengde i mm (for vridningsvinkel)."),
          G: Pos.optional().describe("Skjærmodul i MPa."),
          T: Num.optional().describe("Torsjonsmoment i segmentet, i force_unit·m (kNm eller Nm)."),
        }),
      )
      .min(1),
    tau_y: Pos.optional().describe("Flyteskjærspenning i MPa (gir største tillatte T, og nødvendig veggtykkelse)."),
  }),
  z.strictObject({
    case: z.literal("curvature"),
    E: Pos.describe("E i MPa."),
    R: Pos.describe("Krumningsradius til nøytralaksen i mm (f.eks. trommelradius)."),
    c: Pos.describe("Avstand fra nøytralaksen til ytterfiberen i mm (f.eks. D/2)."),
    I: Pos.optional().describe("Annet arealmoment i mm⁴ (gir momentet M = EI/R)."),
  }),
  z.strictObject({
    case: z.literal("biaxial_bending"),
    force_unit: ForceUnit,
    Iy: Pos.describe("Iy i mm⁴ om arealsenteret (hovedakse)."),
    Iz: Pos.describe("Iz i mm⁴ om arealsenteret (hovedakse)."),
    A: Pos.optional().describe("Areal i mm² (bare hvis N er med)."),
    N: Num.default(0).describe("Aksialkraft, strekk positiv."),
    My: Num.optional().describe("Moment om y-aksen i force_unit·m; positivt gir strekk for z > 0."),
    Mz: Num.optional().describe("Moment om z-aksen i force_unit·m; positivt gir strekk for y < 0."),
    points: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          y: Num.describe("mm fra arealsenteret."),
          z: Num.describe("mm fra arealsenteret."),
          strain: Num.optional().describe("Målt lengdetøyning (f.eks. 1185e-6). Med to målinger og E finnes My og Mz."),
        }),
      )
      .min(1),
    E: Pos.optional().describe("E i MPa (trengs når tøyninger er målt)."),
  }),
  z.strictObject({
    case: z.literal("elastic_line"),
    coefficients: z.array(Num).min(1).describe("c0, c1, c2 … i w(x) = faktor · Σ c_k (x/L)^k."),
    factor: z.string().min(1).describe("Den symbolske faktoren foran parentesen, f.eks. 'q0 L^4 / (360 EI)'."),
    at: z.array(Num).default([0, 1]).describe("Verdier av x/L der w, φ, M, V og q skal oppgis."),
  }),
]);
export type StrengthInput = z.infer<typeof StrengthInput>;

export interface Quantity {
  name: string;
  value: number | string;
  unit: string;
  formula: string;
}

export interface StrengthResult {
  case: string;
  quantities: Quantity[];
  missing: string[];
  notes: string[];
}

const KN = (u: "N" | "kN") => (u === "kN" ? 1e3 : 1);

function area(s: z.infer<typeof Area> | undefined): { A?: number; D?: number; how: string } {
  if (!s) return { how: "" };
  if (s.A) return { A: s.A, D: s.D, how: "A oppgitt" };
  if (s.D && s.t) {
    const d = s.D - 2 * s.t;
    return { A: (Math.PI * (s.D ** 2 - d ** 2)) / 4, D: s.D, how: "A = π(D² − d²)/4" };
  }
  if (s.D) return { A: (Math.PI * s.D ** 2) / 4, D: s.D, how: "A = πD²/4" };
  if (s.b && s.h) return { A: s.b * s.h, D: s.b, how: "A = b·h" };
  return { how: "" };
}

function axial(i: Extract<StrengthInput, { case: "axial" }>): StrengthResult {
  const q: Quantity[] = [];
  const missing: string[] = [];
  const f = KN(i.force_unit);
  const { A, D, how } = area(i.section);
  if (A) q.push({ name: "A", value: A, unit: "mm²", formula: how });
  const P = i.P !== undefined ? i.P * f : undefined;
  let sigma = P !== undefined && A ? P / A : undefined;
  if (sigma !== undefined) q.push({ name: "σ", value: sigma, unit: "MPa", formula: "σ = P/A" });
  let eps = i.dL !== undefined && i.L ? i.dL / i.L : undefined;
  if (eps !== undefined) q.push({ name: "ε", value: eps, unit: "", formula: "ε = ΔL/L" });
  let E = i.E;
  if (!E && sigma !== undefined && eps) {
    E = sigma / eps;
    q.push({ name: "E", value: E, unit: "MPa", formula: "E = σ/ε" });
  }
  if (eps === undefined && sigma !== undefined && E) {
    eps = sigma / E;
    q.push({ name: "ε", value: eps, unit: "", formula: "ε = σ/E" });
  }
  if (sigma === undefined && eps !== undefined && E) {
    sigma = E * eps;
    q.push({ name: "σ", value: sigma, unit: "MPa", formula: "σ = E·ε" });
  }
  if (i.dL === undefined && eps !== undefined && i.L) q.push({ name: "ΔL", value: eps * i.L, unit: "mm", formula: "ΔL = ε·L = PL/(EA)" });
  const Dref = D ?? i.section?.b;
  let epsT = i.dD !== undefined && Dref ? i.dD / Dref : undefined;
  if (epsT !== undefined) q.push({ name: "εt", value: epsT, unit: "", formula: "εt = ΔD/D" });
  if (epsT !== undefined && eps) q.push({ name: "ν", value: -epsT / eps, unit: "", formula: "ν = −εt/ε" });
  if (epsT === undefined && i.nu !== undefined && eps !== undefined) {
    epsT = -i.nu * eps;
    q.push({ name: "εt", value: epsT, unit: "", formula: "εt = −ν·ε" });
    if (Dref) q.push({ name: "ΔD", value: epsT * Dref, unit: "mm", formula: "ΔD = εt·D" });
  }
  if (sigma === undefined) missing.push("σ krever P og tverrsnitt (eller ε og E)");
  if (eps === undefined) missing.push("ε krever ΔL og L, eller σ og E");
  return { case: "axial", quantities: q, missing, notes: [] };
}

function thermal(i: Extract<StrengthInput, { case: "thermal" }>): StrengthResult {
  const q: Quantity[] = [];
  const missing: string[] = [];
  const f = KN(i.force_unit);
  const { A, how } = area(i.section);
  if (A) q.push({ name: "A", value: A, unit: "mm²", formula: how });
  if (i.dT !== undefined) {
    const eT = i.alpha * i.dT;
    q.push({ name: "εT", value: eT, unit: "", formula: "εT = αT·ΔT" });
    q.push({ name: "ΔL_T (fri)", value: eT * i.L, unit: "mm", formula: "ΔL = αT·ΔT·L" });
    if (i.restrained) {
      if (i.E) {
        const s = -i.E * eT;
        q.push({ name: "σ (hindret)", value: s, unit: "MPa", formula: "σ = −E·αT·ΔT" });
        if (A) q.push({ name: "N (hindret)", value: (s * A) / f, unit: i.force_unit, formula: "N = σ·A" });
      } else missing.push("E trengs for spenning i en hindret stav");
    }
  }
  if (i.N !== undefined) {
    if (i.E && A) {
      const delta = (i.N * f * i.L) / (i.E * A);
      q.push({ name: "δ (for kort)", value: delta, unit: "mm", formula: "δ = N·L/(E·A)" });
      q.push({ name: "ΔT nødvendig", value: delta / (i.alpha * i.L), unit: "K", formula: "ΔT = δ/(αT·L)" });
    } else missing.push("E og tverrsnitt trengs for forspenning");
  }
  return { case: "thermal", quantities: q, missing, notes: [] };
}

function shear(i: Extract<StrengthInput, { case: "shear" }>): StrengthResult {
  const q: Quantity[] = [];
  const missing: string[] = [];
  const f = KN(i.force_unit);
  const { A, how } = area(i.section);
  if (A) q.push({ name: "A", value: A, unit: "mm²", formula: how });
  let tau: number | undefined;
  if (i.V !== undefined && A) {
    tau = (i.V * f) / (i.planes * A);
    q.push({ name: "τ_middel", value: tau, unit: "MPa", formula: i.planes > 1 ? `τ = V/(${i.planes}·A)` : "τ = V/A" });
  } else missing.push("τ krever V og arealet");
  if (i.displacement !== undefined && i.thickness) {
    const gamma = i.displacement / i.thickness;
    q.push({ name: "γ", value: gamma, unit: "rad", formula: "γ = δ/t" });
    if (tau !== undefined) q.push({ name: "G", value: tau / gamma, unit: "MPa", formula: "G = τ/γ" });
  } else if (i.G && tau !== undefined) q.push({ name: "γ", value: tau / i.G, unit: "rad", formula: "γ = τ/G" });
  return { case: "shear", quantities: q, missing, notes: [] };
}

function torsion(i: Extract<StrengthInput, { case: "torsion" }>): StrengthResult {
  const q: Quantity[] = [];
  const missing: string[] = [];
  const notes: string[] = [];
  const f = KN(i.force_unit) * 1e3; // force_unit·m → N·mm
  let phiTotal = 0;
  let phiKnown = true;
  for (const s of i.segments) {
    const r = s.D / 2;
    const Ip = (Math.PI * (s.D ** 4 - s.d ** 4)) / 32;
    q.push({ name: `Ip (${s.id})`, value: Ip, unit: "mm⁴", formula: s.d > 0 ? "Ip = π(D⁴ − d⁴)/32" : "Ip = πD⁴/32" });
    if (s.d > 0) {
      const t = (s.D - s.d) / 2;
      const rm = (s.D + s.d) / 4;
      const thin = 2 * Math.PI * rm ** 3 * t;
      q.push({ name: `Ip tynnvegget (${s.id})`, value: thin, unit: "mm⁴", formula: "Ip ≈ 2π·rm³·t" });
    }
    if (i.tau_y) q.push({ name: `T_maks (${s.id})`, value: (i.tau_y * Ip) / r / f, unit: `${i.force_unit}m`, formula: "T = τy·Ip/r" });
    if (s.T !== undefined) {
      const T = s.T * f;
      q.push({ name: `τ_maks (${s.id})`, value: (Math.abs(T) * r) / Ip, unit: "MPa", formula: "τ = T·r/Ip" });
      if (s.L && s.G) {
        const phi = (T * s.L) / (s.G * Ip);
        phiTotal += phi;
        q.push({ name: `φ (${s.id})`, value: phi, unit: "rad", formula: "φ = T·L/(G·Ip)" });
      } else phiKnown = false;
      if (i.tau_y && s.d >= 0) {
        // Nødvendig indre diameter for gitt ytre diameter: Ip ≥ T r / τy.
        const needIp = (Math.abs(T) * r) / i.tau_y;
        const d4 = s.D ** 4 - (32 * needIp) / Math.PI;
        if (d4 > 0) {
          const dMax = d4 ** 0.25;
          q.push({ name: `t_min (${s.id})`, value: (s.D - dMax) / 2, unit: "mm", formula: "Ip(D, d) = T·r/τy løst for d, t = (D − d)/2" });
        } else notes.push(`${s.id}: selv massivt tverrsnitt med D = ${s.D} mm flyter for T.`);
      }
    } else phiKnown = false;
  }
  if (i.segments.length > 1 && phiKnown) q.push({ name: "φ total", value: phiTotal, unit: "rad", formula: "φ = Σ Ti·Li/(G·Ip,i)" });
  if (!i.segments.some((s) => s.T !== undefined)) missing.push("T trengs for τ og φ");
  return { case: "torsion", quantities: q, missing, notes };
}

function curvature(i: Extract<StrengthInput, { case: "curvature" }>): StrengthResult {
  const q: Quantity[] = [
    { name: "κ", value: 1 / i.R, unit: "1/mm", formula: "κ = 1/R" },
    { name: "σ_maks", value: (i.E * i.c) / i.R, unit: "MPa", formula: "σ = E·c/R (fra M/EI = 1/R og σ = M·c/I)" },
  ];
  if (i.I) q.push({ name: "M", value: (i.E * i.I) / i.R / 1e6, unit: "kNm", formula: "M = EI/R" });
  return { case: "curvature", quantities: q, missing: [], notes: [] };
}

function biaxial(i: Extract<StrengthInput, { case: "biaxial_bending" }>): StrengthResult {
  const q: Quantity[] = [];
  const missing: string[] = [];
  const f = KN(i.force_unit) * 1e3; // → N·mm
  const sN = i.N && i.A ? (i.N * KN(i.force_unit)) / i.A : 0;
  let My = i.My !== undefined ? i.My * f : undefined;
  let Mz = i.Mz !== undefined ? i.Mz * f : undefined;
  const measured = i.points.filter((p) => p.strain !== undefined);
  if ((My === undefined || Mz === undefined) && measured.length >= 2) {
    if (!i.E) missing.push("E trengs for å gå fra tøyning til spenning");
    else {
      // σ = sN + My z/Iy − Mz y/Iz i to punkter: to likninger, to ukjente.
      const [p, r] = measured as [(typeof measured)[0], (typeof measured)[0]];
      const a11 = p.z / i.Iy;
      const a12 = -p.y / i.Iz;
      const a21 = r.z / i.Iy;
      const a22 = -r.y / i.Iz;
      const b1 = i.E * p.strain! - sN;
      const b2 = i.E * r.strain! - sN;
      const det = a11 * a22 - a12 * a21;
      if (Math.abs(det) < 1e-30) missing.push("De to målepunktene gir ikke uavhengige likninger");
      else {
        My = (b1 * a22 - a12 * b2) / det;
        Mz = (a11 * b2 - b1 * a21) / det;
        q.push({ name: "My", value: My / f, unit: `${i.force_unit}m`, formula: "fra σ = E·ε = My·z/Iy − Mz·y/Iz i to punkter" });
        q.push({ name: "Mz", value: Mz / f, unit: `${i.force_unit}m`, formula: "fra σ = E·ε = My·z/Iy − Mz·y/Iz i to punkter" });
      }
    }
  }
  if (My !== undefined && Mz !== undefined) {
    for (const p of i.points) q.push({ name: `σ (${p.id})`, value: sN + (My * p.z) / i.Iy - (Mz * p.y) / i.Iz, unit: "MPa", formula: "σ = N/A + My·z/Iy − Mz·y/Iz" });
    // Nøytralaksen: σ = 0.
    if (Math.abs(My) > 0 || Math.abs(Mz) > 0) {
      const ang = (Math.atan2(My / i.Iy, Mz / i.Iz) * 180) / Math.PI;
      q.push({ name: "nøytralakse", value: ang, unit: "° fra y-aksen", formula: "My·z/Iy − Mz·y/Iz = 0 (uten N)" });
    }
  } else if (!missing.length) missing.push("My og Mz, eller to målte tøyninger og E");
  return { case: "biaxial_bending", quantities: q, missing, notes: ["Fortegn: σ = N/A + My·z/Iy − Mz·y/Iz, strekk positiv, y og z fra arealsenteret langs hovedaksene."] };
}

const deriv = (c: number[]) => c.slice(1).map((v, k) => v * (k + 1));
const evalAt = (c: number[], x: number) => c.reduceRight((s, v) => s * x + v, 0);
function polyText(c: number[]): string {
  const terms = c
    .map((v, k) => [v, k] as const)
    .filter(([v]) => Math.abs(v) > 1e-12)
    .map(([v, k]) => `${Number(v.toPrecision(10))}${k === 0 ? "" : k === 1 ? "ξ" : `ξ^${k}`}`);
  return terms.length ? terms.join(" + ").replace(/\+ -/g, "− ") : "0";
}

function elasticLine(i: Extract<StrengthInput, { case: "elastic_line" }>): StrengthResult {
  // ξ = x/L. d/dx = (1/L) d/dξ. M = −EI w'', V = dM/dx, q = −dV/dx.
  const w = i.coefficients;
  const w1 = deriv(w);
  const w2 = deriv(w1);
  const w3 = deriv(w2);
  const w4 = deriv(w3);
  const F = `(${i.factor})`;
  const q: Quantity[] = [
    { name: "w(ξ)", value: `${F} · [${polyText(w)}]`, unit: "", formula: "ξ = x/L" },
    { name: "φ(ξ) = dw/dx", value: `${F}/L · [${polyText(w1)}]`, unit: "", formula: "dw/dx = (1/L)·dw/dξ" },
    { name: "M(ξ) = −EI·w''", value: `−EI·${F}/L² · [${polyText(w2)}]`, unit: "", formula: "d²w/dx² = −M/EI" },
    { name: "V(ξ) = dM/dx", value: `−EI·${F}/L³ · [${polyText(w3)}]`, unit: "", formula: "V = dM/dx" },
    { name: "q(ξ) = −dV/dx", value: `EI·${F}/L⁴ · [${polyText(w4)}]`, unit: "", formula: "q = −dV/dx" },
  ];
  for (const x of i.at) {
    q.push({ name: `w(${x})`, value: `${F} · ${Number(evalAt(w, x).toPrecision(10))}`, unit: "", formula: "" });
    q.push({ name: `φ(${x})`, value: `${F}/L · ${Number(evalAt(w1, x).toPrecision(10))}`, unit: "", formula: "" });
    q.push({ name: `M(${x})`, value: `−EI·${F}/L² · ${Number(evalAt(w2, x).toPrecision(10))}`, unit: "", formula: "" });
    q.push({ name: `V(${x})`, value: `−EI·${F}/L³ · ${Number(evalAt(w3, x).toPrecision(10))}`, unit: "", formula: "" });
    q.push({ name: `q(${x})`, value: `EI·${F}/L⁴ · ${Number(evalAt(w4, x).toPrecision(10))}`, unit: "", formula: "" });
  }
  return {
    case: "elastic_line",
    quantities: q,
    missing: [],
    notes: ["Fortegn som i oppgaven: w og q positive oppover, M positivt med strekk på oversiden. Sett inn faktoren og forkort selv ved behov."],
  };
}

export function strength(input: StrengthInput): StrengthResult {
  switch (input.case) {
    case "axial":
      return axial(input);
    case "thermal":
      return thermal(input);
    case "shear":
      return shear(input);
    case "torsion":
      return torsion(input);
    case "curvature":
      return curvature(input);
    case "biaxial_bending":
      return biaxial(input);
    case "elastic_line":
      return elasticLine(input);
  }
}
