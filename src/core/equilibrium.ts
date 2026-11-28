/**
 * Likevekt av frie legemer i planet: partikler og stive legemer, ett eller flere, med kjente krefter,
 * ukjente krefter (langs kjent linje, x/z-par i ledd, momenter), kontaktflater med friksjon, tau over
 * trommel (taufriksjon) og egne betingelser (f.eks. «normalkraften i B er null» ved velting).
 *
 * Likningene er lineære: ΣFx = 0, ΣFz = 0 (og ΣM = 0 om origo for stive legemer) per legeme, pluss
 * friksjons-, tau- og betingelseslikninger. Kvadratisk system løses direkte; flere likninger enn
 * ukjente løses med minste kvadraters metode og sjekkes (er de ikke oppfylt, er legemet ikke i
 * likevekt); færre likninger enn ukjente rapporteres som statisk ubestemt.
 *
 * Akser som i kurset: x mot høyre, z oppover, vinkler mot klokka fra +x, moment positivt mot klokka.
 * Krefter mellom to legemer (Newtons 3. lov) virker positivt på det første og motsatt på det andre.
 */
import { z } from "zod";
import { ForceSpec, forceComponents } from "./forces.js";
import { ForceUnit, LengthUnit } from "./schema.js";
import { solveDense, zeros } from "./solver/linalg.js";

const Num = z.number().refine(Number.isFinite, { error: "Må være et endelig tall." });
const Point = z.strictObject({ x: Num, z: Num });
const Dir = z
  .strictObject({
    angle_deg: Num.optional().describe("Retning i grader mot klokka fra +x."),
    direction: z.strictObject({ dx: Num, dz: Num }).optional().describe("Retningsvektor, f.eks. langs en kabel fra festepunktet."),
  })
  .describe("Retning: angle_deg eller direction.");
const BodyRef = z.string().min(1).optional().describe("Legemet kraften virker på. Utelates når det bare er ett legeme.");
const Pair = z
  .tuple([z.string().min(1), z.string().min(1)])
  .optional()
  .describe("Kraft mellom to legemer: virker som oppgitt på det første og motsatt på det andre (Newtons 3. lov).");

export const EquilibriumInput = z.strictObject({
  units: z.strictObject({ length: LengthUnit, force: ForceUnit }),
  bodies: z
    .array(z.strictObject({ id: z.string().min(1), particle: z.boolean().default(false).describe("true: partikkel/knutepunkt, bare ΣFx = ΣFz = 0.") }))
    .default([{ id: "legeme", particle: false }])
    .describe("Legemene. Standard er ett stivt legeme."),
  known: z
    .array(ForceSpec.extend({ body: BodyRef }))
    .default([])
    .describe("Kjente krefter, f.eks. tyngden W (rett ned, i tyngdepunktet) og påførte krefter. Stive legemer trenger angrepspunkt (at)."),
  moment_about: Point.default({ x: 0, z: 0 }).describe("Punktet momentlikevekten skrives om (standard origo). Velg dreiepunktet, f.eks. leddet i en vektstang: da viser svaret netto moment om det hvis legemet ikke er i likevekt."),
  known_moments: z.array(z.strictObject({ id: z.string().min(1), body: BodyRef, M: Num.describe("Positivt mot klokka.") })).default([]),
  unknowns: z
    .array(
      z.strictObject({
        id: z.string().min(1).describe("Navn, f.eks. 'NAC' eller 'P'."),
        type: z
          .enum(["force", "force_xz", "moment", "position"])
          .describe("force: ukjent størrelse langs kjent retning (stav, kabel, tau, kraft med kjent retning). force_xz: ukjent x- og z-komponent (leddlager, ledd); gir id.x og id.z. moment: ukjent moment (innspenning). position: hvor langt en kjent kraft må flyttes (langs along fra sitt angrepspunkt) for likevekt, f.eks. «hvor må lasten flyttes for at stanga ikke skal dreie»."),
        force: z.string().min(1).optional().describe("Bare for position: id til den kjente kraften som flyttes."),
        along: Dir.optional().describe("Bare for position: retningen kraften flyttes i (standard +x). Positiv verdi = flyttet i denne retningen."),
        dir: Dir.optional().describe("Retningen positiv verdi virker i, på (første) legeme. For kabler og tau: fra festepunktet langs kabelen, så strekk er positivt."),
        at: Point.optional().describe("Angrepspunkt (x, z). Trengs for stive legemer."),
        body: BodyRef,
        between: Pair,
        sign: z.enum(["any", "tension", "nonnegative"]).default("any").describe("tension: kabel/tau, kan bare ta strekk. nonnegative: kan ikke bli negativ."),
      }),
    )
    .default([]),
  contacts: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        at: Point.optional(),
        body: BodyRef,
        between: Pair,
        normal: Dir.describe("Retningen normalkraften virker på legemet: bort fra underlaget, inn i legemet. Skråplan med helning θ: angle_deg = 90 + θ når planet stiger mot høyre."),
        mu: Num.min(0).optional().describe("Friksjonskoeffisient μ (statisk)."),
        mode: z
          .enum(["frictionless", "friction", "impending"])
          .default("friction")
          .describe("frictionless: bare normalkraft. friction: ukjent friksjonskraft, sjekkes mot μN (holder/glir). impending: glidning er i ferd med å starte, F = μN mot bevegelsen."),
        motion: Dir.optional().describe("Bare for impending: retningen legemet er i ferd med å gli (relativt til underlaget)."),
      }),
    )
    .default([])
    .describe("Kontaktflater. Gir ukjente id.N (normalkraft, ≥ 0) og id.F (friksjon langs tangenten t, 90° mot klokka fra normalen)."),
  ropes: z
    .array(
      z.strictObject({
        tight: z.string().min(1).describe("Id til den ukjente tausnordraget på den stramme siden (taubevegelsen går mot denne)."),
        slack: z.string().min(1).describe("Id til snordraget på den slakke siden."),
        mu: Num.min(0),
        wrap_deg: Num.min(0).describe("Omslutningsvinkel β i grader."),
      }),
    )
    .default([])
    .describe("Tau over fast trommel i grensetilstand: T_stram = T_slakk·e^(μβ)."),
  conditions: z
    .array(
      z.strictObject({
        terms: z.array(z.strictObject({ unknown: z.string().min(1), coef: Num.default(1) })).min(1),
        equals: Num.default(0),
      }),
    )
    .default([])
    .describe("Ekstra lineære betingelser, f.eks. velting om A: [{terms: [{unknown: 'B.N'}], equals: 0}]."),
});
export type EquilibriumInput = z.infer<typeof EquilibriumInput>;

export interface SolvedUnknown {
  id: string;
  value: number;
  /** For krefter: komponentene i x og z, på (første) legeme. */
  Fx?: number;
  Fz?: number;
  kind: "force" | "moment" | "position";
  body: string;
  between?: [string, string];
}

export interface ContactCheck {
  id: string;
  N: number;
  F: number;
  mu?: number;
  /** |F|/N: friksjonskoeffisienten som trengs. */
  mu_needed?: number;
  status: "holder" | "glir" | "slipper" | "glatt" | "grense";
}

export type EquilibriumOutcome =
  | {
      status: "ok";
      unknowns: SolvedUnknown[];
      contacts: ContactCheck[];
      warnings: string[];
      /** Største restledd i likevektslikningene, relativt. */
      residual: number;
    }
  | { status: "not_in_equilibrium"; message: string; residuals: { equation: string; value: number }[] }
  | { status: "indeterminate"; message: string; unknowns: number; equations: number }
  | { status: "invalid"; message: string };

const RAD = Math.PI / 180;

function unitOf(d: z.infer<typeof Dir> | undefined): { x: number; z: number } | undefined {
  if (!d) return undefined;
  if (d.direction) {
    const L = Math.hypot(d.direction.dx, d.direction.dz);
    return L > 0 ? { x: d.direction.dx / L, z: d.direction.dz / L } : undefined;
  }
  if (d.angle_deg !== undefined) return { x: Math.cos(d.angle_deg * RAD), z: Math.sin(d.angle_deg * RAD) };
  return undefined;
}

interface Column {
  id: string;
  kind: "force" | "moment" | "position";
  /** For position: momentbidraget per lengdeenhet flytting. */
  mcoef?: number;
  ex: number;
  ez: number;
  at?: { x: number; z: number };
  bodies: [string, number][];
  sign: "any" | "tension" | "nonnegative";
}

export function solveEquilibrium(input: EquilibriumInput): EquilibriumOutcome {
  const bodyIds = input.bodies.map((b) => b.id);
  const bodySet = new Set(bodyIds);
  const single = bodyIds.length === 1 ? bodyIds[0] : undefined;
  const particle = new Map(input.bodies.map((b) => [b.id, b.particle]));
  const resolve = (body: string | undefined, between: [string, string] | undefined, what: string): [string, number][] | string => {
    if (between) {
      for (const b of between) if (!bodySet.has(b)) return `${what}: ukjent legeme «${b}».`;
      return [
        [between[0], 1],
        [between[1], -1],
      ];
    }
    const b = body ?? single;
    if (!b) return `${what}: oppgi body (det er flere legemer).`;
    if (!bodySet.has(b)) return `${what}: ukjent legeme «${b}».`;
    return [[b, 1]];
  };
  const needsPoint = (bodies: [string, number][]) => bodies.some(([b]) => !particle.get(b));

  // --- Kjente krefter og momenter
  const knownLoads: { id?: string; bodies: [string, number][]; Fx: number; Fz: number; at?: { x: number; z: number }; M: number }[] = [];
  const o = input.moment_about;
  for (const k of input.known) {
    const c = forceComponents(k);
    if (Array.isArray(c)) return { status: "invalid", message: c.map((m) => `${m.field}: ${m.reason}`).join(" ") };
    const bodies = resolve(k.body, undefined, k.id);
    if (typeof bodies === "string") return { status: "invalid", message: bodies };
    if (needsPoint(bodies) && !k.at) return { status: "invalid", message: `${k.id}: angrepspunkt (at) trengs for et stivt legeme.` };
    knownLoads.push({ id: k.id, bodies, Fx: c.Fx, Fz: c.Fz, at: k.at, M: 0 });
  }
  for (const m of input.known_moments) {
    const bodies = resolve(m.body, undefined, m.id);
    if (typeof bodies === "string") return { status: "invalid", message: bodies };
    knownLoads.push({ bodies, Fx: 0, Fz: 0, M: m.M });
  }

  // --- Ukjente (kolonner)
  const cols: Column[] = [];
  const ids = new Set<string>();
  const add = (c: Column) => {
    if (ids.has(c.id)) return `To ukjente heter «${c.id}».`;
    ids.add(c.id);
    cols.push(c);
    return undefined;
  };
  for (const u of input.unknowns) {
    const bodies = resolve(u.body, u.between, u.id);
    if (typeof bodies === "string") return { status: "invalid", message: bodies };
    if (u.type !== "moment" && u.type !== "position" && needsPoint(bodies) && !u.at) return { status: "invalid", message: `${u.id}: angrepspunkt (at) trengs for et stivt legeme.` };
    let err: string | undefined;
    if (u.type === "force") {
      const e = unitOf(u.dir);
      if (!e) return { status: "invalid", message: `${u.id}: retningen (dir) mangler.` };
      err = add({ id: u.id, kind: "force", ex: e.x, ez: e.z, at: u.at, bodies, sign: u.sign });
    } else if (u.type === "force_xz") {
      err = add({ id: `${u.id}.x`, kind: "force", ex: 1, ez: 0, at: u.at, bodies, sign: "any" }) ?? add({ id: `${u.id}.z`, kind: "force", ex: 0, ez: 1, at: u.at, bodies, sign: "any" });
    } else if (u.type === "position") {
      const k = knownLoads.find((x) => x.id === u.force);
      if (!k) return { status: "invalid", message: `${u.id}: oppgi force, id til en kjent kraft som flyttes.` };
      const d = unitOf(u.along) ?? { x: 1, z: 0 };
      err = add({ id: u.id, kind: "position", ex: 0, ez: 0, bodies: k.bodies, sign: u.sign, mcoef: d.x * k.Fz - d.z * k.Fx });
    } else err = add({ id: u.id, kind: "moment", ex: 0, ez: 0, bodies, sign: u.sign });
    if (err) return { status: "invalid", message: err };
  }
  const rows: { coef: Map<string, number>; rhs: number; label: string }[] = [];
  const contactInfo: { id: string; n: { x: number; z: number }; t: { x: number; z: number }; mu?: number; mode: string }[] = [];
  for (const c of input.contacts) {
    const bodies = resolve(c.body, c.between, c.id);
    if (typeof bodies === "string") return { status: "invalid", message: bodies };
    if (needsPoint(bodies) && !c.at) return { status: "invalid", message: `${c.id}: kontaktpunktet (at) trengs for et stivt legeme.` };
    const n = unitOf(c.normal);
    if (!n) return { status: "invalid", message: `${c.id}: normalretningen mangler.` };
    const t = { x: -n.z, z: n.x };
    const err = add({ id: `${c.id}.N`, kind: "force", ex: n.x, ez: n.z, at: c.at, bodies, sign: "nonnegative" });
    if (err) return { status: "invalid", message: err };
    if (c.mode !== "frictionless") {
      const e2 = add({ id: `${c.id}.F`, kind: "force", ex: t.x, ez: t.z, at: c.at, bodies, sign: "any" });
      if (e2) return { status: "invalid", message: e2 };
    }
    if (c.mode === "impending") {
      if (c.mu === undefined) return { status: "invalid", message: `${c.id}: μ trengs for glidning i grensetilstand.` };
      const m = unitOf(c.motion);
      if (!m) return { status: "invalid", message: `${c.id}: oppgi motion (retningen legemet er i ferd med å gli).` };
      const s = Math.sign(m.x * t.x + m.z * t.z);
      if (s === 0) return { status: "invalid", message: `${c.id}: bevegelsen står vinkelrett på flaten.` };
      // Friksjonen virker mot bevegelsen: F_t = −s·μ·N.
      rows.push({ coef: new Map([[`${c.id}.F`, 1], [`${c.id}.N`, s * c.mu]]), rhs: 0, label: `friksjon ${c.id}: F = μN mot bevegelsen` });
    }
    contactInfo.push({ id: c.id, n, t, mu: c.mu, mode: c.mode });
  }
  for (const r of input.ropes) {
    for (const id of [r.tight, r.slack]) if (!ids.has(id)) return { status: "invalid", message: `Tau: ukjent «${id}».` };
    rows.push({ coef: new Map([[r.tight, 1], [r.slack, -Math.exp(r.mu * r.wrap_deg * RAD)]]), rhs: 0, label: `tau: ${r.tight} = ${r.slack}·e^(μβ)` });
  }
  for (const c of input.conditions) {
    const coef = new Map<string, number>();
    for (const t of c.terms) {
      if (!ids.has(t.unknown)) return { status: "invalid", message: `Betingelse: ukjent «${t.unknown}». Kjente navn: ${[...ids].join(", ")}.` };
      coef.set(t.unknown, (coef.get(t.unknown) ?? 0) + t.coef);
    }
    rows.push({ coef, rhs: c.equals, label: `betingelse ${c.terms.map((t) => t.unknown).join(" + ")} = ${c.equals}` });
  }

  // --- Likevektslikninger per legeme
  const span = Math.max(
    1e-9,
    ...input.known.flatMap((k) => (k.at ? [Math.abs(k.at.x), Math.abs(k.at.z)] : [])),
    ...cols.flatMap((c) => (c.at ? [Math.abs(c.at.x), Math.abs(c.at.z)] : [])),
  );
  const eqs: { coef: Map<string, number>; rhs: number; label: string; scale: number }[] = [];
  for (const b of bodyIds) {
    const fx = new Map<string, number>();
    const fz = new Map<string, number>();
    const mo = new Map<string, number>();
    let rx = 0;
    let rz = 0;
    let rm = 0;
    for (const c of cols) {
      for (const [bb, s] of c.bodies) {
        if (bb !== b) continue;
        if (c.kind === "moment") mo.set(c.id, (mo.get(c.id) ?? 0) + s);
        else if (c.kind === "position") mo.set(c.id, (mo.get(c.id) ?? 0) + s * c.mcoef!);
        else {
          fx.set(c.id, (fx.get(c.id) ?? 0) + s * c.ex);
          fz.set(c.id, (fz.get(c.id) ?? 0) + s * c.ez);
          if (c.at) mo.set(c.id, (mo.get(c.id) ?? 0) + s * ((c.at.x - o.x) * c.ez - (c.at.z - o.z) * c.ex));
        }
      }
    }
    for (const k of knownLoads) {
      for (const [bb, s] of k.bodies) {
        if (bb !== b) continue;
        rx -= s * k.Fx;
        rz -= s * k.Fz;
        rm -= s * (k.M + (k.at ? (k.at.x - o.x) * k.Fz - (k.at.z - o.z) * k.Fx : 0));
      }
    }
    eqs.push({ coef: fx, rhs: rx, label: `ΣFx = 0 (${b})`, scale: 1 });
    eqs.push({ coef: fz, rhs: rz, label: `ΣFz = 0 (${b})`, scale: 1 });
    if (!particle.get(b)) eqs.push({ coef: mo, rhs: rm, label: `ΣM = 0 om (${o.x}, ${o.z}) (${b})`, scale: 1 / span });
  }
  const all = [...eqs, ...rows.map((r) => ({ ...r, scale: 1 }))];
  const n = cols.length;
  const m = all.length;
  if (n === 0) return { status: "invalid", message: "Ingen ukjente å løse for." };
  if (m < n) {
    return {
      status: "indeterminate",
      message: `Statisk ubestemt: ${n} ukjente, men bare ${m} likninger. Mangler ${n - m}: legg til en betingelse (f.eks. glidning i grensetilstand eller en kraft som er null), eller sjekk om noen ukjente er unødvendige.`,
      unknowns: n,
      equations: m,
    };
  }
  const colIndex = new Map(cols.map((c, k) => [c.id, k]));
  const A = zeros(m, n);
  const b = new Float64Array(m);
  all.forEach((e, r) => {
    for (const [id, v] of e.coef) A[r]![colIndex.get(id)!]! += v * e.scale;
    b[r] = e.rhs * e.scale;
  });
  // Kvadratisk: direkte. Ellers normallikningene (AᵀA x = Aᵀb).
  let x: Float64Array;
  if (m === n) {
    const sol = solveDense(A, b);
    if ("singular" in sol) {
      return {
        status: "indeterminate",
        message: `Likningene er ikke uavhengige (mekanisme eller ubestemt), rundt «${cols[sol.singular]?.id ?? "?"}». Sjekk retningene: tre krefter som er parallelle eller går gjennom samme punkt gir ikke en entydig løsning.`,
        unknowns: n,
        equations: m,
      };
    }
    x = sol.x;
  } else {
    const AtA = zeros(n, n);
    const Atb = new Float64Array(n);
    for (let r = 0; r < m; r++) {
      for (let i = 0; i < n; i++) {
        Atb[i]! += A[r]![i]! * b[r]!;
        for (let j = 0; j < n; j++) AtA[i]![j]! += A[r]![i]! * A[r]![j]!;
      }
    }
    const sol = solveDense(AtA, Atb);
    if ("singular" in sol) return { status: "indeterminate", message: `Likningene bestemmer ikke «${cols[sol.singular]?.id ?? "?"}».`, unknowns: n, equations: m };
    x = sol.x;
  }
  // Kontroll: alle likninger.
  const loadScale = Math.max(1e-300, ...knownLoads.map((k) => Math.hypot(k.Fx, k.Fz) + Math.abs(k.M) / span), ...Array.from(x, Math.abs));
  const residuals = all.map((e, r) => {
    let s = -b[r]!;
    for (let i = 0; i < n; i++) s += A[r]![i]! * x[i]!;
    return { equation: e.label, value: s / e.scale };
  });
  const rel = Math.max(0, ...residuals.map((r, k) => Math.abs(r.value * all[k]!.scale) / loadScale));
  if (rel > 1e-9) {
    const bad = residuals.filter((r, k) => Math.abs(r.value * all[k]!.scale) / loadScale > 1e-9);
    // Netto moment: restleddet i momentlikningen er ΣM av alle kreftene (med de ukjente så godt de passer).
    const turn = bad
      .filter((r) => r.equation.startsWith("ΣM"))
      .map((r) => `${r.equation.replace(" = 0", "")}: netto moment ${Number(r.value.toPrecision(6))} (${r.value > 0 ? "legemet dreier mot klokka" : "legemet dreier med klokka"})`);
    return {
      status: "not_in_equilibrium",
      message: `Legemet er ikke i likevekt med disse kreftene (${m} likninger, ${n} ukjente, ingen løsning oppfyller alle). ${turn.length ? turn.join("; ") + "." : `Ikke oppfylt: ${bad.map((r) => r.equation).join(", ")}.`}`,
      residuals: bad,
    };
  }

  const tol = 1e-9 * loadScale;
  const clean = (v: number) => (Math.abs(v) < tol ? 0 : v);
  const unknowns: SolvedUnknown[] = cols.map((c, k) => {
    const v = clean(x[k]!);
    const first = c.bodies[0]!;
    return {
      id: c.id,
      value: v,
      kind: c.kind,
      body: first[0],
      ...(c.bodies.length > 1 ? { between: [c.bodies[0]![0], c.bodies[1]![0]] as [string, string] } : {}),
      ...(c.kind === "force" ? { Fx: clean(v * c.ex), Fz: clean(v * c.ez) } : {}),
    };
  });
  const value = (id: string) => unknowns.find((u) => u.id === id)?.value ?? 0;
  const warnings: string[] = [];
  for (const c of cols) {
    const v = value(c.id);
    if (c.sign === "tension" && v < -tol) warnings.push(`${c.id} = ${v.toPrecision(4)} < 0: kabelen/tauet kan ikke ta trykk, den blir slakk. Løsningen gjelder ikke; fjern den og løs på nytt.`);
    if (c.sign === "nonnegative" && v < -tol && !c.id.endsWith(".N")) warnings.push(`${c.id} = ${v.toPrecision(4)} er negativ, men kan ikke være det.`);
  }
  const contacts: ContactCheck[] = contactInfo.map((ci) => {
    const N = value(`${ci.id}.N`);
    const F = ci.mode === "frictionless" ? 0 : value(`${ci.id}.F`);
    if (N < -tol) {
      warnings.push(`${ci.id}: N = ${N.toPrecision(4)} < 0, kontakten slipper (legemet letter eller velter). Løsningen gjelder ikke.`);
      return { id: ci.id, N, F, ...(ci.mu !== undefined ? { mu: ci.mu } : {}), status: "slipper" };
    }
    if (ci.mode === "frictionless") return { id: ci.id, N, F, status: "glatt" };
    if (ci.mode === "impending") return { id: ci.id, N, F, mu: ci.mu, mu_needed: ci.mu, status: "grense" };
    const need = N > tol ? Math.abs(F) / N : Math.abs(F) > tol ? Infinity : 0;
    const status = ci.mu === undefined || need <= ci.mu + 1e-12 ? "holder" : "glir";
    return { id: ci.id, N, F, ...(ci.mu !== undefined ? { mu: ci.mu } : {}), mu_needed: need, status };
  });
  for (const c of contacts) if (c.status === "glir") warnings.push(`${c.id}: friksjonen som trengs (μ = ${c.mu_needed!.toPrecision(3)}) er større enn μ = ${c.mu}: legemet glir. Løs med mode: impending for å finne kraften ved glidning.`);
  return { status: "ok", unknowns, contacts, warnings, residual: rel };
}
