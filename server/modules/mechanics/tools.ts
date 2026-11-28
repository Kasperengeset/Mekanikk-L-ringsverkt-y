/**
 * Mekanikk-verktøyene for MCP. All regning skjer i src/core (samme løser som webappen); verktøyene
 * oversetter mellom Claude og løseren og skriver resultatet slik at Claude forklarer ut fra det.
 *
 * Claude leser tekstinnholdet; structuredContent har de samme tallene maskinlesbart (og modellen),
 * til visningen i chatten (MCP Apps, milepæl 2) og andre klienter.
 */
import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { solveForceSystem, ForceSystemInput, type ForceComponents } from "../../../src/core/forces.js";
import { Member, Model, Node, Support, type PointLoad } from "../../../src/core/schema.js";
import { validateModel } from "../../../src/core/validate.js";
import { evalPoly, solve } from "../../../src/core/solver/index.js";
import { sectionGeometry } from "../../../src/core/stress.js";
import { forceFactor, lengthFactor } from "../../../src/core/units.js";
import { formatNumber } from "../../../src/ui/format.js";
import { forcesLink, modelLink } from "../../../src/ui/share.js";
import type { SubjectModule, ToolContext, ToolDefinition } from "../../platform/mcp.js";
import { moreTools } from "./more-tools.js";

/** Visningen i chatten for begge verktøyene (src/ui/embed, bygd til dist/mcp-ui/visning.html). */
export const VIEW_URI = "ui://mekanikk/visning.html";

/** Relativ likevektsresidual som godtas (kravet er 1e-6; løseren selv krever 1e-9). */
export const RESIDUAL_LIMIT = 1e-6;

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
const fmt = (v: number) => formatNumber(v, 4);

function text(t: string, structured?: Record<string, unknown>, isError = false): CallToolResult {
  return { content: [{ type: "text", text: t }], ...(structured ? { structuredContent: structured } : {}), ...(isError ? { isError: true } : {}) };
}

const EXPLAIN = "Forklar for studenten ut fra disse tallene. Ikke regn dem på nytt selv, og ikke legg til tall som ikke står her.";

// ---------------------------------------------------------------- force_system

/**
 * Figuren i oppgaven (brakett, bjelke, mast …) uten lastene. Kreftene settes på som punktlaster i
 * load_node, så appen kan tegne hele konstruksjonen slik webappens egen tolkning gjør.
 */
export const Figure = z
  .strictObject({
    nodes: z.array(Node).min(1).describe("Punktene i figuren: hjørner, endepunkter, opplagre og angrepspunktet, i units.length. y er kursets z (oppover)."),
    members: z.array(Member).describe("Delene av konstruksjonen mellom punktene. kind = beam for stive deler (brakett, bjelke), truss for stenger, tau og wirer."),
    supports: z.array(Support).describe("Opplagrene slik figuren viser dem, f.eks. fixed der braketten er festet i veggen."),
    load_node: z.string().min(1).describe("Id til noden kreftene angriper i, f.eks. 'A'. En kraft med eget angrepspunkt (at) settes i noden på det punktet."),
  })
  .describe("Konstruksjonen slik den er tegnet i oppgaven, uten lastene (kreftene legges på automatisk). Fyll alltid ut når oppgaven har en figur av en konstruksjon.");

export const ForceToolInput = ForceSystemInput.extend({ figure: Figure.optional() });
export type ForceToolInput = z.infer<typeof ForceToolInput>;

/** Bygger modellen av figuren med kreftene som punktlaster, eller sier hvorfor den ikke kan tegnes. */
export function figureModel(input: ForceToolInput, forces: ForceComponents[]): { model: Model } | { problems: string[] } {
  const fig = input.figure!;
  const scale = Math.max(1, ...fig.nodes.flatMap((n) => [Math.abs(n.x), Math.abs(n.y)]));
  const nodeAt = (p: { x: number; z: number }) => fig.nodes.find((n) => Math.abs(n.x - p.x) <= 1e-6 * scale && Math.abs(n.y - p.z) <= 1e-6 * scale)?.id;
  const problems: string[] = [];
  const loads: PointLoad[] = forces.map((f, k) => {
    const spec = input.forces[k]!;
    const node = spec.at ? nodeAt(spec.at) : fig.load_node;
    if (!node) problems.push(`${f.id}: angrepspunktet (${spec.at!.x}, ${spec.at!.z}) er ikke en node i figuren.`);
    return { id: f.id, type: "point", node: node ?? fig.load_node, P: f.magnitude, angle_deg: f.angle_deg };
  });
  if (!fig.nodes.some((n) => n.id === fig.load_node)) problems.push(`load_node «${fig.load_node}» er ikke en node i figuren.`);
  if (problems.length) return { problems };
  const parsed = Model.safeParse({ schemaVersion: 1, units: input.units, nodes: fig.nodes, members: fig.members, supports: fig.supports, loads });
  if (!parsed.success) return { problems: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const v = validateModel(parsed.data);
  if (!v.ok) return { problems: v.issues.filter((i) => i.level === "error").map((i) => i.message) };
  return { model: parsed.data };
}

export const forceSystemTool: ToolDefinition<typeof ForceToolInput> = {
  name: "force_system",
  title: "Kraftsystem: komponenter, resultant og moment",
  description: [
    "Bruk dette verktøyet hver gang en mekanikkoppgave handler om krefter som skal dekomponeres eller summeres: komponenter (Fx, Fz), resultant R, retning, moment om et punkt eller likevekt i et punkt, f.eks. «finn x- og z-komponentene og resultanten av F1, F2 og F3».",
    "Bruk det også når regningen virker enkel: tallene herfra er kontrollert, mens hoderegning ikke er det. Regn ikke komponenter eller resultanter selv; bygg forklaringen på svaret herfra. Ikke for bjelker, rammer og fagverk (bruk solve_structure).",
    "Akser som i kurset: x mot høyre, z oppover. Gi hver kraft slik oppgaven gir den: størrelse + vinkel fra +x, størrelse + retningsvektor (helning som 3:4, eller fra ett punkt til et annet), eller komponenter.",
    "Har oppgaven en figur av en konstruksjon (brakett, bjelke, mast, krok …), fyll alltid ut figure med punktene, delene og opplagrene slik de er tegnet, med mål fra figuren. Da tegner mekintu hele konstruksjonen med kreftene på, ikke bare pilene. Er et mål ukjent, velg et rimelig mål som ser likt ut; tallene i svaret avhenger ikke av figuren.",
    "Står ikke retningen eller størrelsen i oppgaven, still studenten et spørsmål i stedet for å anta; verktøyet svarer med missing_fields.",
  ].join(" "),
  inputSchema: ForceToolInput,
  ui: VIEW_URI,
  async run(input, ctx) {
    const denied = await ctx.consumeTask(`forces:${hash({ u: input.units, ids: input.forces.map((f) => f.id).sort() })}`);
    if (denied) return text(denied, { status: "denied", message: denied }, true);
    const { figure, ...system } = input;
    const r = solveForceSystem(system);
    const u = input.units.force;
    if (r.status === "missing") {
      const lines = r.missing.map((m) => `- ${m.field}: ${m.reason}`);
      return text(`Mangler opplysninger, spør studenten før du regner videre:\n${lines.join("\n")}`, { status: "missing", missing_fields: r.missing });
    }
    if (r.residual > RESIDUAL_LIMIT) return text(`Kontrollen feilet (residual ${r.residual}). Resultatet vises ikke.`, { status: "check_failed", residual: r.residual }, true);
    const fig = figure ? figureModel(input, r.forces) : undefined;
    const model = fig && "model" in fig ? fig.model : undefined;
    const structured = { view: "forces", units: input.units, ...r, ...(model ? { model } : {}) };
    const url = forcesLink(ctx.origin, structured);
    const lines = [
      `Interaktiv figur av ${model ? "konstruksjonen med kreftene" : "kreftene"} (ta med denne lenken i svaret til studenten): ${url}`,
      "Løst med mekintu (deterministisk, kontrollert). Akser: x mot høyre, z oppover; vinkler mot klokka fra +x.",
      "Komponenter:",
      ...r.forces.map((f) => `- ${f.id}: ${f.id}x = ${fmt(f.Fx)} ${u}, ${f.id}z = ${fmt(f.Fz)} ${u} (|${f.id}| = ${fmt(f.magnitude)} ${u}, ${fmt(f.angle_deg)}°)`),
      `Resultant: Rx = ΣFx = ${fmt(r.resultant.Rx)} ${u}, Rz = ΣFz = ${fmt(r.resultant.Rz)} ${u}, R = √(Rx² + Rz²) = ${fmt(r.resultant.R)} ${u}, retning ${fmt(r.resultant.angle_deg)}° fra +x.`,
      ...(r.moment
        ? [
            `Moment om (${fmt(r.moment.about.x)}, ${fmt(r.moment.about.z)}) ${input.units.length}: M = ΣM = ${fmt(r.moment.M)} ${u}${input.units.length} (positivt mot klokka).` +
              (Math.abs(r.moment.M) > 0 ? ` Om et dreiepunkt der: ikke i momentlikevekt, ${r.moment.M > 0 ? "dreier mot klokka" : "dreier med klokka"}.` : " Momentlikevekt om punktet."),
          ]
        : []),
      ...(r.rotated
        ? [
            `Komponenter i t–n-aksene (t ${fmt(r.rotated.angle_deg)}° fra +x, n 90° mot klokka fra t):`,
            ...r.rotated.forces.map((x) => `- ${x.id}: ${x.id}t = ${fmt(x.Ft)} ${u}, ${x.id}n = ${fmt(x.Fn)} ${u}`),
            `- R: Rt = ${fmt(r.rotated.Rt)} ${u}, Rn = ${fmt(r.rotated.Rn)} ${u}`,
          ]
        : []),
      ...(r.line_of_action
        ? [
            `Resultantens angrepslinje: moment om origo M0 = ${fmt(r.line_of_action.M_origin)} ${u}${input.units.length}` +
              (r.line_of_action.x_at_z0 !== undefined ? `, krysser x-aksen i x = ${fmt(r.line_of_action.x_at_z0)} ${input.units.length}` : "") +
              (r.line_of_action.z_at_x0 !== undefined ? `, krysser z-aksen i z = ${fmt(r.line_of_action.z_at_x0)} ${input.units.length}` : "") +
              ".",
          ]
        : []),
      r.equilibrium
        ? "Systemet er i likevekt (R = 0)."
        : r.moment
          ? `R ≠ 0: kreftene alene er ikke i likevekt. Står legemet i et ledd i momentpunktet, tar leddet opp R; da avgjør bare momentet om det dreier. For hvor en kraft må flyttes, bruk solve_equilibrium med en ukjent av type position.`
          : "Systemet er ikke i likevekt (R ≠ 0).",
      ...(fig && "problems" in fig
        ? [`Figuren ble ikke tegnet (bare kreftene vises): ${fig.problems.join(" ")} Rett figure og kall verktøyet på nytt hvis konstruksjonen skal vises.`]
        : []),
      `Har studenten ${ctx.origin}/app åpen og er innlogget, vises figuren der automatisk.`,
      EXPLAIN,
    ];
    await ctx.publish(structured);
    return text(lines.join("\n"), { ...structured, open_url: url });
  },
};

// ---------------------------------------------------------------- solve_structure

/** Modellskjemaet uten feltene Claude ikke trenger å fylle ut. */
export const StructureInput = Model.omit({ schemaVersion: true, provenance: true });

export interface StructureSummary {
  status: "ok";
  units: Model["units"];
  determinacy: { classification: string; n_s: number };
  reactions: { node: string; H: number; V: number; M: number }[];
  members: {
    id: string;
    kind: "beam" | "truss";
    length: number;
    N: { max: number; at_max: number; min: number; at_min: number };
    V: { max: number; at_max: number; min: number; at_min: number };
    M: { max: number; at_max: number; min: number; at_min: number };
  }[];
  equilibrium_residual: number;
  open_url: string;
  /** Forskyvninger i nodene (mm) og rotasjoner (rad). quantitative = false når tverrsnitt mangler (bare formen er riktig). */
  displacements: { quantitative: boolean; nodes: { node: string; ux: number; uz: number; rot: number }[] };
  /** Største normalspenning per element (MPa), når tverrsnittet er oppgitt. */
  stresses: { member: string; sigma_max: number; at: number; fiber: "top" | "bottom"; sigma_min: number; at_min: number }[];
  /** Forlengelse av staver (mm), når tverrsnittet er oppgitt. */
  elongations: { member: string; dL: number }[];
  springs: { node: string; direction: string; force: number; displacement: number }[];
}

/** Løser modellen og gjør resultatene om til oppgavens enheter. */
export function solveStructureModel(model: Model, origin: string): StructureSummary | { status: "invalid" | "mechanism" | "check_failed"; message: string; issues?: { message: string }[] } {
  const r = solve(model);
  if (r.status === "invalid") return { status: "invalid", message: "Modellen er ikke gyldig.", issues: r.issues.map((i) => ({ message: i.message })) };
  if (r.status === "mechanism") return { status: "mechanism", message: r.message };
  if (r.status === "equilibrium_failed" || r.equilibrium.relative > RESIDUAL_LIMIT)
    return { status: "check_failed", message: "Likevektskontrollen feilet, så resultatene vises ikke." };
  const f = forceFactor(model.units);
  const l = lengthFactor(model.units);
  const ext = (e: { max: { value: number; x: number }; min: { value: number; x: number } }, k: number) => ({
    max: e.max.value / k,
    at_max: e.max.x / l,
    min: e.min.value / k,
    at_min: e.min.x / l,
  });
  const quantitative = !r.deformationQualitative;
  const sectionOf = (memberId: string) => {
    const sid = model.members.find((m) => m.id === memberId)?.section;
    const sec = sid ? model.sections.find((x) => x.id === sid) : undefined;
    return sec && !sec.assumed ? sec : undefined;
  };
  const stresses: StructureSummary["stresses"] = [];
  const elongations: StructureSummary["elongations"] = [];
  for (const m of r.members) {
    const sec = sectionOf(m.id);
    if (!sec) continue;
    const { A, I, E } = m.section;
    if (m.kind === "truss") {
      const N = evalPoly(m.pieces[0]!.N, 0);
      elongations.push({ member: m.id, dL: ((N * m.length) / (E * A)) * 1e3 });
    }
    const g = sectionGeometry(sec);
    let best = { v: -Infinity, x: 0, fiber: "top" as "top" | "bottom" };
    let worst = { v: Infinity, x: 0 };
    for (const p of m.pieces) {
      for (let k = 0; k <= 200; k++) {
        const x = p.x0 + ((p.x1 - p.x0) * k) / 200;
        const N = evalPoly(p.N, x);
        const M = m.kind === "truss" ? 0 : evalPoly(p.M, x);
        for (const [fiber, y] of [["top", g.top], ["bottom", g.bottom]] as const) {
          const sgm = (N / A - (M * y) / I) / 1e6;
          if (sgm > best.v) best = { v: sgm, x, fiber };
          if (sgm < worst.v) worst = { v: sgm, x };
        }
      }
    }
    stresses.push({ member: m.id, sigma_max: best.v, at: best.x / l, fiber: best.fiber, sigma_min: worst.v, at_min: worst.x / l });
  }
  return {
    status: "ok",
    units: model.units,
    determinacy: { classification: r.determinacy.classification, n_s: r.determinacy.n_s },
    displacements: {
      quantitative,
      nodes: Object.entries(r.displacements).map(([node, d]) => ({ node, ux: d.ux * 1e3, uz: d.uy * 1e3, rot: d.rz })),
    },
    stresses,
    elongations,
    springs: r.springs.map((sp) => ({ node: sp.node, direction: sp.direction, force: sp.direction === "rz" ? sp.force / (f * l) : sp.force / f, displacement: sp.direction === "rz" ? sp.displacement : sp.displacement * 1e3 })),
    reactions: r.reactions.map((x) => ({ node: x.node, H: x.Fx / f, V: x.Fy / f, M: x.M / (f * l) })),
    members: r.members.map((m) => ({
      id: m.id,
      kind: m.kind,
      length: m.length / l,
      N: ext(m.extremes.N, f),
      V: ext(m.extremes.V, f),
      M: ext(m.extremes.M, f * l),
    })),
    equilibrium_residual: r.equilibrium.relative,
    open_url: modelLink(origin, model),
  };
}

function structureText(s: StructureSummary, model: Model): string {
  const F = s.units.force;
  const L = s.units.length;
  const supports = new Map(model.supports.map((x) => [x.node, x.type]));
  const zero = (v: number, scale: number) => Math.abs(v) <= 1e-9 * Math.max(scale, 1e-300);
  const scale = Math.max(1, ...s.reactions.flatMap((r) => [Math.abs(r.H), Math.abs(r.V)]));
  const val = (v: number) => fmt(zero(v, scale) ? 0 : v);
  const det = s.determinacy.classification === "determinate" ? "statisk bestemt" : `statisk ubestemt (n = ${s.determinacy.n_s})`;
  const lines = [
    `Interaktiv figur med diagrammer og snitt i 3D (ta med denne lenken i svaret til studenten): ${s.open_url}`,
    `Løst med mekintu (deterministisk; likevekt kontrollert, relativ residual ${s.equilibrium_residual.toExponential(1)}). Konstruksjonen er ${det}.`,
    `Opplagerkrefter (H positiv mot høyre, V positiv oppover, M positivt mot klokka):`,
    ...s.reactions.map((r) => `- ${r.node}: H = ${val(r.H)} ${F}, V = ${val(r.V)} ${F}${supports.get(r.node) === "fixed" ? `, M = ${val(r.M)} ${F}${L}` : ""}`),
    "Største og minste snittkrefter per element (x målt fra elementets i-ende):",
    ...s.members.map((m) => {
      const part = (q: "N" | "V" | "M", unit: string) => {
        const e = m[q];
        if (val(e.min) === val(e.max)) return `${q} = ${val(e.max)} ${unit} (konstant)`;
        return `${q} fra ${val(e.min)} (x = ${fmt(e.at_min)} ${L}) til ${val(e.max)} ${unit} (x = ${fmt(e.at_max)} ${L})`;
      };
      return m.kind === "truss" ? `- ${m.id} (stav, ${fmt(m.length)} ${L}): N = ${val(m.N.max)} ${F}` : `- ${m.id} (${fmt(m.length)} ${L}): ${part("N", F)}; ${part("V", F)}; ${part("M", `${F}${L}`)}`;
    }),
    "Fortegn: N > 0 er strekk. dM/dx = V. M > 0 gir strekk på høyre side sett fra i mot j (underkant for en bjelke tegnet fra venstre mot høyre).",
    ...(s.springs.length ? ["Fjærer:", ...s.springs.map((sp) => `- ${sp.node} (${sp.direction}): kraft ${val(sp.force)} ${sp.direction === "rz" ? `${F}${L}` : F}, forskyvning ${fmt(sp.displacement)} ${sp.direction === "rz" ? "rad" : "mm"}`)] : []),
    ...(s.displacements.quantitative
      ? [
          "Forskyvninger i nodene (ux mot høyre, uz oppover, rotasjon mot klokka):",
          ...s.displacements.nodes.map((d) => `- ${d.node}: ux = ${fmt(Math.abs(d.ux) < 1e-9 ? 0 : d.ux)} mm, uz = ${fmt(Math.abs(d.uz) < 1e-9 ? 0 : d.uz)} mm, θ = ${fmt(Math.abs(d.rot) < 1e-12 ? 0 : d.rot)} rad`),
          "Trengs forskyvningen i et punkt inne i et element (f.eks. midtsnitt), legg en node der og kall på nytt.",
        ]
      : ["Forskyvninger er ikke oppgitt: minst ett element mangler tverrsnitt og E (sections med shape og E i Pa). Formen i figuren er bare kvalitativ."]),
    ...(s.elongations.length ? ["Forlengelse av staver (ΔL = NL/EA):", ...s.elongations.map((e) => `- ${e.member}: ΔL = ${fmt(e.dL)} mm`)] : []),
    ...(s.stresses.length
      ? [
          "Normalspenning σ = N/A ± M/W (strekk positiv), største og minste per element:",
          ...s.stresses.map((st) => `- ${st.member}: σ_maks = ${fmt(st.sigma_max)} MPa (${st.fiber === "top" ? "øvre" : "nedre"} fiber, x = ${fmt(st.at)} ${L}), σ_min = ${fmt(st.sigma_min)} MPa (x = ${fmt(st.at_min)} ${L})`),
        ]
      : []),
    `Har studenten ${new URL(s.open_url).origin}/app åpen og er innlogget, vises konstruksjonen der automatisk.`,
    EXPLAIN,
  ];
  return lines.join("\n");
}

export const solveStructureTool: ToolDefinition<typeof StructureInput> = {
  name: "solve_structure",
  title: "Løs bjelke, ramme eller fagverk",
  description: [
    "Bruk dette verktøyet hver gang en mekanikkoppgave har en bjelke, ramme eller et fagverk med opplagre og laster: opplagerkrefter, stavkrefter, snittkrefter N, V og M, diagrammer eller statisk bestemthet.",
    "Det løser konstruksjonen med en verifisert løser (direkte stivhetsmetode, eksakte snittkrefter, likevektskontroll). Regn ikke reaksjoner eller snittkrefter selv, heller ikke enkle; bygg forklaringen på svaret herfra.",
    "Fyll ut modellen ut fra oppgaven: koordinater og laster i oppgavens egne enheter (units), y oppover (kursets z), vinkler mot klokka fra +x.",
    "Spør oppgaven om forskyvninger, rotasjoner, forlengelser eller spenninger, gi tverrsnittet (sections med shape, f.eks. profile IPE300 eller rectangle, og E i Pa, assumed: false); svaret gir da forskyvninger i nodene og største normalspenning per element. Legg en node der forskyvningen skal leses av (f.eks. midtsnitt).",
    "En underliggende bjelke eller annen elastisk støtte kan gis som fjær (springs: node, retning, stivhet k).",
    "Spør studenten hvis noe er uklart i figuren (opplagertype, mål, retning på last) i stedet for å anta.",
    "Svaret vises som en interaktiv figur i chatten (konstruksjon, N/V/M-diagrammer, snitt i 3D) og har en lenke til fullskjermvisning.",
  ].join(" "),
  inputSchema: StructureInput,
  ui: VIEW_URI,
  async run(input, ctx: ToolContext) {
    const parsed = Model.safeParse({ ...input, schemaVersion: 1, provenance: [] });
    if (!parsed.success) {
      const missing = parsed.error.issues.map((i) => ({ field: i.path.join("."), reason: i.message }));
      return text(`Modellen er ufullstendig:\n${missing.map((m) => `- ${m.field}: ${m.reason}`).join("\n")}`, { status: "missing", missing_fields: missing });
    }
    const model = parsed.data;
    const geometry = { u: model.units, n: model.nodes, m: model.members.map((m) => [m.i, m.j, m.kind]), s: model.supports };
    const denied = await ctx.consumeTask(`structure:${hash(geometry)}`);
    if (denied) return text(denied, { status: "denied", message: denied }, true);
    const s = solveStructureModel(model, ctx.origin);
    if (s.status !== "ok") {
      const detail = "issues" in s && s.issues ? `\n${s.issues.map((i) => `- ${i.message}`).join("\n")}` : "";
      const hint =
        s.status === "mechanism"
          ? " Konstruksjonen kan bevege seg fritt (mekanisme): sjekk opplagrene og leddene med studenten."
          : s.status === "invalid"
            ? " Rett modellen og prøv igjen; spør studenten om det som mangler."
            : "";
      return text(`${s.message}${detail}${hint}`, { status: s.status, message: s.message, ...("issues" in s ? { issues: s.issues } : {}) });
    }
    const structured = { view: "structure", ...s, model } as unknown as Record<string, unknown>;
    await ctx.publish(structured);
    return text(structureText(s, model), structured);
  },
};

export const mechanics: SubjectModule = {
  id: "mechanics",
  title: "Mekanikk (statikk)",
  instructions: [
    "mekintu gir verifiserte beregninger for statikk på nivå med TKT4116 Mekanikk 1 ved NTNU.",
    "Når studenten spør om en mekanikkoppgave, skal tallene alltid komme fra verktøyene, også når regningen er enkel. Kall verktøyet før du regner noe selv:",
    "force_system for kjente krefter (dekomponering, også langs et skråplan, resultant og angrepslinje, moment);",
    "solve_equilibrium for ukjente krefter på frie legemer (skråplan, kabler, friksjon, velting, tau over trommel, flere legemer);",
    "solve_structure for bjelker, rammer og fagverk (opplagerkrefter, stavkrefter, N/V/M, forskyvninger og spenninger når tverrsnitt og E er oppgitt, fjæropplager);",
    "load_helper for vanntrykk, egenvekt og fordelte laster q(x) før solve_structure;",
    "section_properties for areal, arealsenter, I og W (Steiner); design_section for nødvendig dimensjon og kapasitet ut fra fy;",
    "strength for formler i fasthetslære (spenning/tøyning, temperatur, skjær, torsjon, krumning, skjev bøyning, elastisk linje);",
    "solve_space_cantilever for romlige utkragere med bøyning og torsjon. En oppgave kan trenge flere verktøy etter hverandre.",
    "Tolk oppgaven (figur eller tekst) til verktøyets skjema; spør studenten når figuren er uklar.",
    "Forklar ut fra verktøyets resultater og bruk kursets begreper (fritt legeme, likevektslikninger, snittmetoden). Ta alltid med lenken til den interaktive figuren fra verktøysvaret i svaret ditt.",
  ].join(" "),
  tools: [forceSystemTool as unknown as ToolDefinition, solveStructureTool as unknown as ToolDefinition, ...moreTools],
  resources: [
    {
      uri: VIEW_URI,
      name: "mekintu: visning",
      description: "Interaktiv figur av kraftsystemet eller konstruksjonen, med diagrammer og snitt i 3D.",
      path: "/mcp-ui/visning.html",
    },
  ],
};
