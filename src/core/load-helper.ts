/**
 * Laster som må regnes ut før konstruksjonen kan løses: hydrostatisk vanntrykk, egenvekt og fordelte
 * laster med vilkårlig intensitet q(s) = Σ c·s^p (f.eks. vind q(z) = 8·z^0,4). Gir intensitetene som
 * solve_structure tar imot, og resultanten med angrepspunkt. Eksakt integrasjon (potensledd).
 *
 * Enheter: SI (m, kg/m³, m/s²) for vanntrykk og egenvekt, resultat i kN; for q(s) står c i oppgavens
 * enhet og resultatet i samme enhet (f.eks. kN/m og m gir kN).
 */
import { z } from "zod";

const Num = z.number().refine(Number.isFinite, { error: "Må være et endelig tall." });
const Pos = Num.refine((v) => v > 0, { error: "Må være større enn null." });

export const LoadInput = z.discriminatedUnion("case", [
  z.strictObject({
    case: z.literal("hydrostatic"),
    rho: Pos.default(1000).describe("Densitet i kg/m³ (ferskvann 1000)."),
    g: Pos.default(9.81).describe("Tyngdens akselerasjon (bruk oppgavens verdi)."),
    depth: Pos.describe("Vanndybden d i m ved bunnen av flaten (vannspeilet ligger d over bunnen)."),
    width: Pos.default(1).describe("Bredden b ut av planet i m."),
    from_depth: Num.min(0).default(0).describe("Dybden der flaten starter (0 når flaten går helt opp til vannspeilet)."),
  }),
  z.strictObject({
    case: z.literal("self_weight"),
    rho: Pos.describe("Densitet i kg/m³ (armert betong 2500, stål 7850)."),
    g: Pos.default(9.81),
    A: Pos.optional().describe("Tverrsnittsareal i m²."),
    b: Pos.optional().describe("Bredde i m (sammen med h)."),
    h: Pos.optional().describe("Høyde i m."),
    length: Pos.optional().describe("Lengde i m for total tyngde."),
  }),
  z.strictObject({
    case: z.literal("function"),
    terms: z
      .array(z.strictObject({ c: Num.describe("Koeffisient."), p: Num.min(0).describe("Potens (kan være brøk, f.eks. 0.4).") }))
      .min(1)
      .describe("q(s) = Σ c·s^p."),
    from: Num.min(0).describe("Start av lasten, s-koordinat."),
    to: Num.describe("Slutt av lasten, s-koordinat."),
    samples: z.array(Num).default([]).describe("s-verdier der q skal oppgis (f.eks. til å tegne lasten)."),
  }),
]);
export type LoadInput = z.infer<typeof LoadInput>;

export interface LoadResult {
  case: string;
  lines: { name: string; value: number; unit: string; formula: string }[];
  /** Klar til solve_structure (fordelt last), når det gir mening. */
  distributed?: { w_start: number; w_end: number; unit: string; note: string };
  notes: string[];
}

export function loadHelper(input: LoadInput): LoadResult {
  switch (input.case) {
    case "hydrostatic": {
      const { rho, g, depth: d, width: b, from_depth: d0 } = input;
      if (d0 >= d) throw new Error("from_depth må være mindre enn depth.");
      const p0 = (rho * g * d0) / 1000; // kPa
      const p1 = (rho * g * d) / 1000;
      const h = d - d0;
      const R = ((p0 + p1) / 2) * h * b; // kN
      // Angrepspunkt målt opp fra bunnen av flaten (trapes).
      const zr = (h * (2 * p0 + p1)) / (3 * (p0 + p1));
      return {
        case: "hydrostatic",
        lines: [
          { name: "p (topp av flaten)", value: p0, unit: "kPa", formula: "p = ρ·g·d0" },
          { name: "p (bunn)", value: p1, unit: "kPa", formula: "p = ρ·g·d" },
          { name: "R", value: R, unit: "kN", formula: "R = ½(p_topp + p_bunn)·h·b" },
          { name: "angrepspunkt over bunnen", value: zr, unit: "m", formula: d0 === 0 ? "h/3" : "h(2p_topp + p_bunn)/(3(p_topp + p_bunn))" },
        ],
        distributed: { w_start: p1 * b, w_end: p0 * b, unit: "kN/m", note: "Fra bunnen (w_start) til toppen av flaten (w_end), vinkelrett på flaten." },
        notes: [],
      };
    }
    case "self_weight": {
      const A = input.A ?? (input.b && input.h ? input.b * input.h : undefined);
      if (!A) throw new Error("Oppgi A, eller b og h.");
      const q = (input.rho * input.g * A) / 1000;
      const lines = [{ name: "q (egenvekt)", value: q, unit: "kN/m", formula: "q = ρ·g·A" }];
      if (input.length) lines.push({ name: "G (total)", value: q * input.length, unit: "kN", formula: "G = q·L" });
      return { case: "self_weight", lines, distributed: { w_start: q, w_end: q, unit: "kN/m", note: "Vertikal, per lengde langs elementet (basis: length)." }, notes: [] };
    }
    case "function": {
      const { terms, from: a, to: b } = input;
      if (!(b > a)) throw new Error("to må være større enn from.");
      const q = (s: number) => terms.reduce((sum, t) => sum + t.c * s ** t.p, 0);
      const R = terms.reduce((sum, t) => sum + (t.c * (b ** (t.p + 1) - a ** (t.p + 1))) / (t.p + 1), 0);
      const S = terms.reduce((sum, t) => sum + (t.c * (b ** (t.p + 2) - a ** (t.p + 2))) / (t.p + 2), 0);
      const lines = [
        { name: "R", value: R, unit: "", formula: "R = ∫ q(s) ds" },
        { name: "s_R", value: S / R, unit: "", formula: "s_R = ∫ s·q(s) ds / R" },
        { name: `q(${a})`, value: q(a), unit: "", formula: "" },
        { name: `q(${b})`, value: q(b), unit: "", formula: "" },
        ...input.samples.map((s) => ({ name: `q(${s})`, value: q(s), unit: "", formula: "" })),
      ];
      const linear = terms.every((t) => t.p === 0 || t.p === 1);
      return {
        case: "function",
        lines,
        ...(linear ? { distributed: { w_start: q(a), w_end: q(b), unit: "som c", note: "Lineær last: kan settes rett inn i solve_structure." } } : {}),
        notes: linear
          ? []
          : [
              "Lasten er ikke lineær. For opplagerkrefter og stavkrefter kan den erstattes av resultanten R i s_R (som punktlast i solve_structure). Snittkreftene inne i elementet med lasten blir da bare riktige utenfor lastens utstrekning.",
            ],
      };
    }
  }
}
