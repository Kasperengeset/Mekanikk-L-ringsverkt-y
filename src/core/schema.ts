/**
 * Modellskjemaet: den eneste kontrakten mellom LLM-en, løseren og visningen.
 *
 * Enheter: geometri og laster står i enhetene i `units` (oppgavens enheter), slik at
 * LLM-en kan skrive av tallene fra oppgaven uten å regne om. Tverrsnittsdata (E, A, I)
 * står alltid i SI (Pa, m², m⁴). `units.ts` gjør om til SI før løseren bruker modellen.
 *
 * Koordinater: x mot høyre, y oppover. Vinkler i grader, positivt mot klokka fra +x.
 *
 * Symbolske oppgaver (F, q, L, a i stedet for tall): hvert grunnsymbol settes til 1 i m og kN
 * (L = 1 m, F = 1 kN, q = 1 kN/m, M0 = 1 kNm), og alt annet skrives som multipler (0,25L → 0.25,
 * 2F → P: 2, F = qL → P: 1). Tall som står i oppgaven, beholdes. `symbols` sier hvilke symboler
 * som er satt til 1, så visningen kan skrive resultatene symbolsk (f.eks. 0,1125 FL).
 *
 * Avvik fra skjemaet i spesifikasjonen (se docs/spesifikasjon.pdf, s. 2):
 *  - Punktlast er gitt som størrelse `P` og retning `angle_deg` i stedet for Fx/Fy, så
 *    LLM-en slipper å dekomponere skrå laster selv. Kan stå i en node eller på et element (`member` + `at`).
 *  - Fordelt last har `direction` (global_y | global_x | local_y) og `basis` (length | projection).
 *  - Moment kan stå på et element (`member` + `at`).
 *  - `provenance` har `entity_kind`, `field` og `alternatives`, så bekreftelsessteget kan bytte med ett klikk.
 *  - `asked` bruker `node` for nodereferanser og `at` for posisjon (andel av elementlengden).
 *  - `schemaVersion` for migrering av lagrede modeller og testsettet.
 */
import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

const Id = z.string().min(1);
const Fraction = z.number().min(0).max(1);

export const LengthUnit = z.enum(["mm", "cm", "m"]);
export const ForceUnit = z.enum(["N", "kN", "MN"]);

export const Units = z
  .strictObject({ length: LengthUnit, force: ForceUnit })
  .describe("Enhetene oppgaven bruker. Alle koordinater og laster i modellen står i disse enhetene.");

export const Node = z.strictObject({
  id: Id.describe("Kort unik id, f.eks. 'A'."),
  x: z.number().describe("x-koordinat (mot høyre) i units.length."),
  y: z.number().describe("y-koordinat (oppover) i units.length."),
});

export const Release = z
  .strictObject({
    i: z.boolean().describe("true = momentledd i i-enden."),
    j: z.boolean().describe("true = momentledd i j-enden."),
  })
  .describe("Momentledd (indre ledd) i elementendene. Brukes bare for kind = beam.");

export const MemberKind = z.enum(["beam", "truss"]);

export const Member = z.strictObject({
  id: Id,
  i: Id.describe("Id til startnoden."),
  j: Id.describe("Id til sluttnoden."),
  kind: MemberKind.describe("beam = bjelke/rammeelement (N, V, M). truss = fagverksstav (bare N)."),
  section: Id.optional().describe("Id til tverrsnitt i sections. Utelates hvis oppgaven ikke oppgir tverrsnitt."),
  release: Release.optional(),
});

const Positive = z.number().positive();

export const SectionShape = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("rectangle"),
    b: Positive.describe("Bredde (vinkelrett på rammens plan)."),
    h: Positive.describe("Høyde (i rammens plan, bøyes om denne)."),
    unit: LengthUnit,
  }),
  z.strictObject({ type: z.literal("circle"), D: Positive.describe("Diameter."), unit: LengthUnit }),
  z.strictObject({ type: z.literal("tube"), D: Positive.describe("Ytre diameter."), t: Positive.describe("Veggtykkelse."), unit: LengthUnit }),
  z.strictObject({
    type: z.literal("profile"),
    name: z.string().min(1).describe("Profilnavn som i oppgaven, f.eks. 'IPE300'."),
    axis: z.enum(["strong", "weak"]).describe("Akse profilet bøyes om. strong er vanlig for bjelker."),
  }),
  z.strictObject({
    type: z.literal("composite"),
    unit: LengthUnit,
    parts: z
      .array(
        z.strictObject({
          b: Positive,
          h: Positive,
          z: z.number().describe("Underkant av delen, målt fra underkant av tverrsnittet."),
          hole: z.boolean().describe("true for en utsparing som trekkes fra."),
        }),
      )
      .min(1)
      .describe("Rektangler sentrert om den vertikale symmetriaksen."),
  }),
]);

export const Section = z.strictObject({
  id: Id,
  E: Positive.optional().describe("Elastisitetsmodul i Pa, hvis oppgitt."),
  A: Positive.optional().describe("Areal i m², bare hvis det står som tall i oppgaven."),
  I: Positive.optional().describe("Annet arealmoment i m⁴, bare hvis det står som tall i oppgaven."),
  shape: SectionShape.optional().describe("Tverrsnittets form med målene slik de står i oppgaven. A og I regnes ut av appen."),
  assumed: z.boolean().describe("true hvis tverrsnittet ikke er oppgitt i oppgaven."),
});

export const SupportType = z.enum(["fixed", "pinned", "roller"]);

export const Support = z.strictObject({
  node: Id,
  type: SupportType.describe("fixed = fast innspenning, pinned = fastlager, roller = rullelager/glidelager."),
  angle_deg: z
    .number()
    .optional()
    .describe("Bare for roller: helningen til underlaget i grader, mot klokka fra +x. 0 = horisontalt underlag (vertikal reaksjon)."),
});

export const Spring = z.strictObject({
  node: Id,
  direction: z.enum(["x", "y", "rz"]).describe("x/y: fjær i den retningen (f.eks. en underliggende bjelke modellert som fjær). rz: rotasjonsfjær."),
  k: Positive.describe("Fjærstivhet i units.force/units.length (rz: units.force·units.length per radian)."),
});

export const PointLoad = z.strictObject({
  id: Id,
  type: z.literal("point"),
  node: Id.optional().describe("Noden lasten står i. Bruk enten node, eller member + at."),
  member: Id.optional(),
  at: Fraction.optional().describe("Posisjon langs elementet som andel av lengden fra i-enden (0–1)."),
  P: z.number().describe("Størrelse i units.force."),
  angle_deg: z.number().describe("Retningen pilen peker, i grader mot klokka fra +x. Nedover = -90, oppover = 90, mot høyre = 0, mot venstre = 180."),
});

export const DistributedDirection = z.enum(["global_y", "global_x", "local_y"]);
export const DistributedBasis = z.enum(["length", "projection"]);

export const DistributedLoad = z.strictObject({
  id: Id,
  type: z.literal("distributed"),
  member: Id,
  w_start: z.number().describe("Intensitet ved `from` i units.force per units.length, positiv i +direction."),
  w_end: z.number().describe("Intensitet ved `to`."),
  from: Fraction.describe("Start som andel av elementlengden fra i-enden."),
  to: Fraction.describe("Slutt som andel av elementlengden fra i-enden."),
  direction: DistributedDirection.describe(
    "global_y: vertikal (nedover = negativ w). global_x: horisontal. local_y: vinkelrett på elementet, +local_y er 90° mot klokka fra retningen i→j.",
  ),
  basis: DistributedBasis.describe(
    "length: per lengde langs elementet (f.eks. egenvekt). projection: per projisert lengde vinkelrett på lastretningen (f.eks. snø per horisontal lengde). Ingen forskjell for local_y.",
  ),
});

export const MomentLoad = z.strictObject({
  id: Id,
  type: z.literal("moment"),
  node: Id.optional().describe("Noden momentet står i. Bruk enten node, eller member + at."),
  member: Id.optional(),
  at: Fraction.optional(),
  M: z.number().describe("Moment i units.force·units.length, positivt mot klokka."),
});

export const Load = z.discriminatedUnion("type", [PointLoad, DistributedLoad, MomentLoad]);

export const AskedQuantity = z.enum([
  "reaction",
  "member_force",
  "internal_forces",
  "diagrams",
  "N_max",
  "V_max",
  "M_max",
  "displacement",
  "rotation",
]);

export const Asked = z.strictObject({
  quantity: AskedQuantity.describe(
    "reaction = opplagerkrefter, member_force = stavkraft, internal_forces = N/V/M i et snitt, diagrams = N-, V- og M-diagram.",
  ),
  node: Id.optional(),
  member: Id.optional(),
  at: Fraction.optional(),
});

export const EntityKind = z.enum(["node", "member", "section", "support", "load", "dimension", "asked"]);

export const Provenance = z.strictObject({
  entity_kind: EntityKind,
  entity: Id.describe("Id til entiteten. For opplager: nodens id."),
  field: z.string().optional().describe("Feltet usikkerheten gjelder, f.eks. 'type' eller 'x'."),
  confidence: Fraction.describe("Hvor sikker tolkningen er, 0–1. Under 0,7 utheves for studenten."),
  note: z.string().describe("Kort forklaring på norsk bokmål."),
  alternatives: z.array(z.string()).optional().describe("Andre mulige verdier for feltet, f.eks. ['pinned', 'roller']."),
});

export const SymbolKind = z.enum(["length", "force", "distributed", "moment"]);

export const SymbolDef = z.strictObject({
  name: z.string().min(1).describe("Symbolet slik det står i oppgaven, f.eks. 'L', 'a', 'F', 'q', 'M0'."),
  kind: SymbolKind.describe("length (m), force (kN), distributed (kN/m) eller moment (kNm). Symbolet er satt til 1 i denne enheten."),
});

export const Model = z.strictObject({
  schemaVersion: z.literal(SCHEMA_VERSION),
  units: Units,
  nodes: z.array(Node).min(1),
  members: z.array(Member),
  sections: z.array(Section).default([]),
  supports: z.array(Support),
  springs: z.array(Spring).default([]).describe("Elastiske opplagre (fjærer). Utelates når oppgaven ikke har fjærer."),
  loads: z.array(Load),
  asked: z.array(Asked).default([]),
  provenance: z.array(Provenance).default([]),
  /** Grunnsymbolene som er satt til 1. Tom for oppgaver med bare tall. */
  symbols: z.array(SymbolDef).default([]),
});

/** Det LLM-en sender inn med verktøyet submit_model. */
export const SubmitModelInput = z.strictObject({
  model: Model,
  // Påkrevd i JSON Schema-en LLM-en ser, men en utelatt liste godtas som tom i stedet for å koste et nytt forsøk.
  questions: z
    .array(z.string())
    .default([])
    .describe("Spørsmål til studenten på norsk bokmål om ting som er tvetydige i oppgaven. Tom liste hvis ingen."),
});

export type Units = z.infer<typeof Units>;
export type Node = z.infer<typeof Node>;
export type Member = z.infer<typeof Member>;
export type Section = z.infer<typeof Section>;
export type SectionShape = z.infer<typeof SectionShape>;
export type SupportType = z.infer<typeof SupportType>;
export type Support = z.infer<typeof Support>;
export type Spring = z.infer<typeof Spring>;
export type PointLoad = z.infer<typeof PointLoad>;
export type DistributedLoad = z.infer<typeof DistributedLoad>;
export type MomentLoad = z.infer<typeof MomentLoad>;
export type Load = z.infer<typeof Load>;
export type Asked = z.infer<typeof Asked>;
export type Provenance = z.infer<typeof Provenance>;
export type SymbolDef = z.infer<typeof SymbolDef>;
export type Model = z.infer<typeof Model>;
/** Modell slik den skrives for hånd (felt med standardverdi kan utelates). */
export type ModelInput = z.input<typeof Model>;
export type SubmitModelInput = z.infer<typeof SubmitModelInput>;

/** Nøkkelord som strict tool use ikke støtter. Zod validerer dem i stedet, etter at svaret er mottatt. */
const UNSUPPORTED_KEYWORDS = new Set([
  "$schema",
  "default",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
]);

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function sanitize(node: Json): Json {
  if (Array.isArray(node)) return node.map(sanitize);
  if (node === null || typeof node !== "object") return node;
  const out: { [key: string]: Json } = {};
  for (const [key, value] of Object.entries(node)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) continue;
    // Strict tool use støtter anyOf, ikke oneOf.
    out[key === "oneOf" ? "anyOf" : key] = sanitize(value);
  }
  return out;
}

/**
 * JSON Schema for et Zod-skjema, tilpasset strict tool use: felt med standardverdi er påkrevd
 * (LLM-en skal ta stilling), og nøkkelord API-et ikke støtter, er fjernet.
 */
export function toLlmJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { io: "output", target: "draft-2020-12" }) as Json;
  return sanitize(raw) as Record<string, unknown>;
}
