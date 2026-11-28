/**
 * Dimensjonering og kapasitet etter kursets kriterium: største normalspenning |N|/A + |M|/W ≤ fy
 * (og |N|/A ≤ fy for staver). Gir nødvendig dimensjon (kontinuerlig og neste standardverdi), utnyttelse,
 * største moment ved gitt N, og lastfaktoren fy/σ (alle laster skaleres lineært, f.eks. q_maks).
 *
 * Enheter: krefter i kN, moment i kNm, mål i mm, fy i MPa (N/mm²).
 */
import { z } from "zod";
import { PROFILES } from "./sections.js";

const Num = z.number().refine(Number.isFinite, { error: "Må være et endelig tall." });
const Pos = Num.refine((v) => v > 0, { error: "Må være større enn null." });

export const DesignInput = z.strictObject({
  N: Num.default(0).describe("Aksialkraft i kN i det dimensjonerende snittet (strekk positiv)."),
  M: Num.default(0).describe("Bøyemoment i kNm i samme snitt."),
  fy: Pos.describe("Flytespenning i MPa."),
  section: z
    .discriminatedUnion("type", [
      z.strictObject({ type: z.literal("round"), find: z.literal("D").describe("Massivt rundstål: finn diameteren D.") }),
      z.strictObject({ type: z.literal("tube"), t: Pos.describe("Kjent veggtykkelse i mm."), find: z.literal("D") }),
      z.strictObject({ type: z.literal("rectangle"), b: Pos.describe("Kjent bredde i mm."), find: z.literal("h") }),
      z.strictObject({ type: z.literal("ipe"), axis: z.enum(["strong", "weak"]).default("strong"), find: z.literal("profile") }),
      z
        .strictObject({
          type: z.literal("given"),
          A: Pos.optional().describe("Areal i mm²."),
          W: Pos.optional().describe("Motstandsmoment W = I/c i mm³ (minste, mot den mest påkjente fiberen)."),
          profile: z.string().optional().describe("Eller et profilnavn, f.eks. 'IPE200' (strong axis)."),
          axis: z.enum(["strong", "weak"]).default("strong"),
        })
        .describe("Kontroll av et gitt tverrsnitt: utnyttelse, M_maks og lastfaktor."),
    ])
    .describe("Hva som skal finnes."),
});
export type DesignInput = z.infer<typeof DesignInput>;

export interface DesignResult {
  criterion: string;
  required?: { name: string; value: number; unit: string };
  chosen?: { name: string; A: number; W: number; sigma: number; utilization: number };
  check?: { A?: number; W?: number; sigma: number; utilization: number; M_max?: number; load_factor: number };
  notes: string[];
}

export class DesignError extends Error {}

/** Minste x i [lo, hi] med g(x) ≤ 0, for avtakende g (bisection). */
function bisect(g: (x: number) => number, lo: number, hi: number): number {
  let a = lo;
  let b = hi;
  while (g(b) > 0) {
    b *= 2;
    if (b > 1e7) throw new DesignError("Fant ingen dimensjon som holder.");
  }
  for (let k = 0; k < 200; k++) {
    const m = (a + b) / 2;
    if (g(m) > 0) a = m;
    else b = m;
  }
  return b;
}

export function design(input: DesignInput): DesignResult {
  const N = Math.abs(input.N) * 1e3; // N
  const M = Math.abs(input.M) * 1e6; // Nmm
  const fy = input.fy;
  const sigma = (A: number, W: number) => N / A + (W > 0 ? M / W : M > 0 ? Infinity : 0);
  const criterion = M > 0 ? "|N|/A + |M|/W ≤ fy" : "|N|/A ≤ fy";
  const notes: string[] = [];
  if (input.N < 0) notes.push("N er trykk: knekning er ikke kontrollert (pensum i Mekanikk 2).");
  const s = input.section;
  switch (s.type) {
    case "round": {
      const D = bisect((d) => sigma((Math.PI * d * d) / 4, (Math.PI * d ** 3) / 32) - fy, 0, 10);
      const Dc = Math.ceil(D);
      const A = (Math.PI * Dc * Dc) / 4;
      const W = (Math.PI * Dc ** 3) / 32;
      return { criterion, required: { name: "D", value: D, unit: "mm" }, chosen: { name: `Ø${Dc}`, A, W, sigma: sigma(A, W), utilization: sigma(A, W) / fy }, notes };
    }
    case "tube": {
      const t = s.t;
      const props = (D: number) => {
        const d = Math.max(0, D - 2 * t);
        return { A: (Math.PI * (D * D - d * d)) / 4, W: (Math.PI * (D ** 4 - d ** 4)) / (32 * D) };
      };
      const D = bisect((x) => {
        const p = props(x);
        return sigma(p.A, p.W) - fy;
      }, 2 * t, 4 * t);
      const Dc = Math.ceil(D);
      const p = props(Dc);
      return { criterion, required: { name: "D", value: D, unit: "mm" }, chosen: { name: `Ø${Dc}×${t}`, ...p, sigma: sigma(p.A, p.W), utilization: sigma(p.A, p.W) / fy }, notes };
    }
    case "rectangle": {
      const b = s.b;
      const h = bisect((x) => sigma(b * x, (b * x * x) / 6) - fy, 0, 10);
      const hc = Math.ceil(h);
      const A = b * hc;
      const W = (b * hc * hc) / 6;
      return { criterion, required: { name: "h", value: h, unit: "mm" }, chosen: { name: `${b}×${hc}`, A, W, sigma: sigma(A, W), utilization: sigma(A, W) / fy }, notes };
    }
    case "ipe": {
      const list = Object.entries(PROFILES)
        .map(([name, p]) => ({ name, A: p.A, W: s.axis === "weak" ? p.Iz / (p.b / 2) : p.Iy / (p.h / 2) }))
        .sort((a, b) => a.A - b.A);
      const ok = list.find((p) => sigma(p.A, p.W) <= fy);
      if (!ok) throw new DesignError("Ingen IPE-profil i tabellen holder.");
      return { criterion, chosen: { name: ok.name, A: ok.A, W: ok.W, sigma: sigma(ok.A, ok.W), utilization: sigma(ok.A, ok.W) / fy }, notes };
    }
    case "given": {
      let A = s.A;
      let W = s.W;
      if (s.profile) {
        const p = PROFILES[s.profile.replace(/\s+/g, "").toUpperCase()];
        if (!p) throw new DesignError(`Ukjent profil «${s.profile}».`);
        A = p.A;
        W = s.axis === "weak" ? p.Iz / (p.b / 2) : p.Iy / (p.h / 2);
      }
      if (N > 0 && !A) throw new DesignError("A trengs når N ≠ 0.");
      if (M > 0 && !W) throw new DesignError("W trengs når M ≠ 0.");
      const sig = (N > 0 ? N / A! : 0) + (M > 0 ? M / W! : 0);
      const M_max = W ? ((fy - (A && N > 0 ? N / A : 0)) * W) / 1e6 : undefined;
      return {
        criterion,
        check: { ...(A ? { A } : {}), ...(W ? { W } : {}), sigma: sig, utilization: sig / fy, ...(M_max !== undefined ? { M_max } : {}), load_factor: sig > 0 ? fy / sig : Infinity },
        notes,
      };
    }
  }
}
