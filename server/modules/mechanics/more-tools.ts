/**
 * Verktøyene utover kraftsystem og konstruksjon: likevekt av frie legemer (friksjon, tau, flere legemer),
 * tverrsnittsdata, fasthetslære, dimensjonering, lasthjelper og romlige utkragere. All regning skjer i
 * src/core; her oversettes input og output, og svaret skrives slik at Claude forklarer ut fra tallene.
 *
 * Kvote: likevekt og romlige utkragere er egne oppgaver og teller. Hjelpeverktøyene (tverrsnitt,
 * fasthetslære, dimensjonering, laster) teller ikke, siden de brukes sammen med en oppgave.
 */
import { createHash } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { design, DesignError, DesignInput } from "../../../src/core/design.js";
import { solveEquilibrium, EquilibriumInput } from "../../../src/core/equilibrium.js";
import { loadHelper, LoadInput } from "../../../src/core/load-helper.js";
import { sectionProperties, SectionError, SectionInput } from "../../../src/core/section-props.js";
import { solveSpace, SpaceInput } from "../../../src/core/space.js";
import { strength, StrengthInput } from "../../../src/core/strength.js";
import { formatNumber } from "../../../src/ui/format.js";
import { forcesLink } from "../../../src/ui/share.js";
import type { ToolDefinition } from "../../platform/mcp.js";

/** Samme visning som force_system og solve_structure (se tools.ts). */
const VIEW_URI = "ui://mekanikk/visning.html";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
const fmt = (v: number) => formatNumber(Math.abs(v) < 1e-12 ? 0 : v, 4);
const EXPLAIN = "Forklar for studenten ut fra disse tallene. Ikke regn dem på nytt selv, og ikke legg til tall som ikke står her.";

function text(t: string, structured?: Record<string, unknown>, isError = false): CallToolResult {
  return { content: [{ type: "text", text: t }], ...(structured ? { structuredContent: structured } : {}), ...(isError ? { isError: true } : {}) };
}

// ---------------------------------------------------------------- solve_equilibrium

export const equilibriumTool: ToolDefinition<typeof EquilibriumInput> = {
  name: "solve_equilibrium",
  title: "Likevekt av fritt legeme: ukjente krefter, friksjon, velting",
  description: [
    "Bruk dette verktøyet når ukjente krefter på et fritt legeme skal finnes ut fra likevekt: kloss på skråplan, kabler og tau i et knutepunkt, normalkraft og friksjon, kraften som skal til for at noe glir eller velter, tau over trommel (taufriksjon), og systemer med flere legemer (krefter mellom dem etter Newtons 3. lov).",
    "Beskriv det frie legemet: kjente krefter (tyngde W rett ned i tyngdepunktet, påførte krefter) med angrepspunkt, og ukjente: force (ukjent størrelse langs kjent retning, f.eks. kabel, stav, tau eller en kraft P med kjent retning), force_xz (leddlager), moment (innspenning). Kontaktflater gir normalkraft id.N og friksjon id.F: mode friction sjekker om friksjonen holder, impending gir F = μN mot bevegelsen (glidning i ferd med å starte).",
    "Velting: legg til en betingelse om at normalkraften i hjørnet som letter er null, og løs for kraften. Taufriksjon: ropes med stram og slakk side.",
    "Momentlikevekt om et dreiepunkt (vektstang, vippe, bom): sett leddet i dreiepunktet som force_xz og moment_about i samme punkt. Er legemet ikke i likevekt, sier svaret netto moment og hvilken vei det dreier. Spør oppgaven hvor en kraft må flyttes (eller plasseres) for likevekt, bruk en ukjent av type position.",
    "Bruk partikkel (particle: true) for knutepunkter der alle krefter går gjennom ett punkt. Akser: x mot høyre, z oppover, vinkler mot klokka fra +x.",
    "Ikke for bjelker, rammer og fagverk med fordelte laster og snittkrefter (bruk solve_structure).",
  ].join(" "),
  inputSchema: EquilibriumInput,
  ui: VIEW_URI,
  async run(input, ctx) {
    const denied = await ctx.consumeTask(`equilibrium:${hash({ u: input.units, b: input.bodies.map((b) => b.id), k: input.known.map((k) => k.id).sort() })}`);
    if (denied) return text(denied, { status: "denied", message: denied }, true);
    const r = solveEquilibrium(input);
    const F = input.units.force;
    const L = input.units.length;
    if (r.status === "invalid") return text(`Inputen er ikke gyldig: ${r.message}`, { status: "invalid", message: r.message });
    if (r.status === "indeterminate") return text(r.message, { status: "indeterminate", message: r.message });
    if (r.status === "not_in_equilibrium")
      return text(`${r.message}\nRestledd: ${r.residuals.map((x) => `${x.equation}: ${fmt(x.value)}`).join("; ")}`, { status: "not_in_equilibrium", message: r.message, residuals: r.residuals });
    const lines = [
      "Løst med mekintu (deterministisk; alle likevektslikninger kontrollert). Akser: x mot høyre, z oppover.",
      "Ukjente:",
      ...r.unknowns.map((u) =>
        u.kind === "moment"
          ? `- ${u.id} = ${fmt(u.value)} ${F}${L} (positivt mot klokka)`
          : u.kind === "position"
            ? `- ${u.id} = ${fmt(u.value)} ${L}: så langt må kraften flyttes fra angrepspunktet sitt (positivt i along-retningen, standard +x) for likevekt`
          : `- ${u.id} = ${fmt(u.value)} ${F}  (x: ${fmt(u.Fx!)} ${F}, z: ${fmt(u.Fz!)} ${F})${u.between ? `, virker på ${u.between[0]}, motsatt på ${u.between[1]}` : ""}`,
      ),
      ...(r.contacts.length
        ? [
            "Kontakter (N normalkraft, F friksjon langs tangenten 90° mot klokka fra normalen):",
            ...r.contacts.map((c) => {
              const st = { holder: "friksjonen holder", glir: "glir (friksjonen er ikke stor nok)", slipper: "kontakten slipper", glatt: "glatt flate", grense: "glidning i grensetilstand (F = μN)" }[c.status];
              return `- ${c.id}: N = ${fmt(c.N)} ${F}, F = ${fmt(c.F)} ${F}${c.mu_needed !== undefined && c.status !== "grense" ? `, trenger μ ≥ ${fmt(c.mu_needed)}` : ""}${c.mu !== undefined ? ` (μ = ${c.mu})` : ""}: ${st}`;
            }),
          ]
        : []),
      ...(r.warnings.length ? ["Merk:", ...r.warnings.map((w) => `- ${w}`)] : []),
    ];
    // Visning for ett legeme: alle kreftene (kjente og funne) som kraftsystem i likevekt.
    let url: string | undefined;
    if (input.bodies.length === 1) {
      const forces = [
        ...input.known.flatMap((k) => {
          const c = k.components ?? null;
          if (c) return [{ id: k.id, Fx: c.Fx, Fz: c.Fz }];
          if (k.magnitude === undefined) return [];
          const a = k.angle_deg !== undefined ? (k.angle_deg * Math.PI) / 180 : k.direction ? Math.atan2(k.direction.dz, k.direction.dx) : undefined;
          return a === undefined ? [] : [{ id: k.id, Fx: k.magnitude * Math.cos(a), Fz: k.magnitude * Math.sin(a) }];
        }),
        ...r.unknowns.filter((u) => u.kind === "force" && Math.hypot(u.Fx!, u.Fz!) > 0).map((u) => ({ id: u.id, Fx: u.Fx!, Fz: u.Fz! })),
      ].map((x) => ({ ...x, magnitude: Math.hypot(x.Fx, x.Fz), angle_deg: (Math.atan2(x.Fz, x.Fx) * 180) / Math.PI }));
      const Rx = forces.reduce((s, x) => s + x.Fx, 0);
      const Rz = forces.reduce((s, x) => s + x.Fz, 0);
      const payload = { view: "forces", units: input.units, forces, resultant: { Rx, Rz, R: Math.hypot(Rx, Rz), angle_deg: 0 }, equilibrium: true };
      url = forcesLink(ctx.origin, payload);
      lines.unshift(`Interaktiv figur av kreftene på det frie legemet (ta med denne lenken i svaret til studenten): ${url}`);
      await ctx.publish(payload);
    }
    lines.push(EXPLAIN);
    return text(lines.join("\n"), { ...r, ...(url ? { open_url: url } : {}) });
  },
};

// ---------------------------------------------------------------- section_properties

export const sectionTool: ToolDefinition<typeof SectionInput> = {
  name: "section_properties",
  title: "Tverrsnittsdata: areal, arealsenter, I (Steiner), W",
  description: [
    "Bruk dette verktøyet for tverrsnittsdata: areal A, arealsenterets plassering, annet arealmoment Iy og Iz med Steiners teorem, produktmoment, hovedakser, motstandsmoment W og polart arealmoment.",
    "Beskriv tverrsnittet som deler: rect (med midtpunkt og eventuell rotasjon), polygon (f.eks. trekant), circle (massivt eller rør), fillet (hulkil, f.eks. mellom flens og steg i et IPE-profil) og profile (tabellprofil som IPE300). Hull og utsparinger med hole: true.",
    "y er vannrett og z loddrett i tverrsnittet; velg origo f.eks. i underkant og midt på. Iy = ∫z² dA brukes for bøyning om y-aksen. Svaret viser hver dels bidrag (eget I og A·d²) så utregningen kan følges.",
  ].join(" "),
  inputSchema: SectionInput,
  run(input) {
    try {
      const r = sectionProperties(input);
      const u = input.unit;
      const lines = [
        "Regnet med mekintu (eksakte formler; Steiners teorem om arealsenteret).",
        `A = ${fmt(r.A)} ${u}²`,
        `Arealsenter: y_C = ${fmt(r.yc)} ${u}, z_C = ${fmt(r.zc)} ${u} (i delenes koordinater)`,
        `Iy = ${fmt(r.Iy)} ${u}⁴, Iz = ${fmt(r.Iz)} ${u}⁴, Iyz = ${fmt(r.Iyz)} ${u}⁴ (om arealsenteret)`,
        ...(Math.abs(r.Iyz) > 1e-9 * Math.max(r.Iy, r.Iz) ? [`Hovedarealmomenter: I1 = ${fmt(r.I1)} ${u}⁴, I2 = ${fmt(r.I2)} ${u}⁴, hovedakse ${fmt(r.principal_angle_deg)}° fra y`] : []),
        `Ytterfibre fra arealsenteret: overkant ${fmt(r.z_top)} ${u}, underkant ${fmt(r.z_bottom)} ${u}, høyre ${fmt(r.y_right)} ${u}, venstre ${fmt(r.y_left)} ${u}`,
        `Wy = Iy/z: overkant ${fmt(r.Wy_top)} ${u}³, underkant ${fmt(r.Wy_bottom)} ${u}³. Wz: ${fmt(r.Wz_right)} / ${fmt(r.Wz_left)} ${u}³`,
        `Ip = Iy + Iz = ${fmt(r.Ip)} ${u}⁴`,
        "Delene (A med fortegn, arealsenter, eget I og Steiner-bidrag A·d²):",
        ...r.parts.map((p) => `- del ${p.index + 1} (${p.shape}): A = ${fmt(p.A)}, (y, z) = (${fmt(p.yc)}, ${fmt(p.zc)}), Iy0 = ${fmt(p.Iy0)}, A·dz² = ${fmt(p.steiner_y)}, Iz0 = ${fmt(p.Iz0)}, A·dy² = ${fmt(p.steiner_z)}`),
        EXPLAIN,
      ];
      return text(lines.join("\n"), { status: "ok", ...r });
    } catch (e) {
      const message = e instanceof SectionError ? e.message : String(e);
      return text(`Kunne ikke regne tverrsnittet: ${message}`, { status: "invalid", message });
    }
  },
};

// ---------------------------------------------------------------- strength

export const StrengthToolInput = z.strictObject({ calculation: StrengthInput.describe("Beregningen; case velger formelsettet.") });
export const LoadToolInput = z.strictObject({ load: LoadInput.describe("Lasten; case velger typen.") });

export const strengthTool: ToolDefinition<typeof StrengthToolInput> = {
  name: "strength",
  title: "Fasthetslære: spenning, tøyning, temperatur, skjær, torsjon, skjev bøyning, elastisk linje",
  description: [
    "Bruk dette verktøyet for formelberegninger i fasthetslære: axial (σ = P/A, ε, E fra måling, tverrkontraksjon ν, ΔL = PL/EA), thermal (temperaturtøyning, hindret utvidelse, forspenning ved oppvarming), shear (middelskjærspenning τ = V/A, enkelt- eller dobbeltskjær, γ og skjærmodul G fra forsøk), torsion (sirkulære tverrsnitt og rør: Ip, τ = T·r/Ip, φ = TL/(G·Ip), sammensatte aksler, største T, nødvendig veggtykkelse), curvature (moment–krumning: σ = E·c/R), biaxial_bending (skjev bøyning: σ i punkter fra My og Mz, eller My og Mz fra målte tøyninger) og elastic_line (gitt w(x) som polynom: φ, M, V og q).",
    "Enheter: lengder i mm, spenninger og moduler i MPa, krefter i N eller kN (force_unit), momenter i force_unit·m.",
  ].join(" "),
  inputSchema: StrengthToolInput,
  run({ calculation }) {
    const r = strength(calculation);
    const lines = [
      "Regnet med mekintu (formlene fra formelarket).",
      ...r.quantities.map((q) => `- ${q.name} = ${typeof q.value === "number" ? fmt(q.value) : q.value}${q.unit ? ` ${q.unit}` : ""}${q.formula ? `   [${q.formula}]` : ""}`),
      ...(r.missing.length ? [`Mangler for resten: ${r.missing.join("; ")}.`] : []),
      ...r.notes,
      EXPLAIN,
    ];
    return text(lines.join("\n"), { status: "ok", ...r });
  },
};

// ---------------------------------------------------------------- design_section

export const designTool: ToolDefinition<typeof DesignInput> = {
  name: "design_section",
  title: "Dimensjonering: nødvendig D, h eller IPE, kapasitet og lastfaktor",
  description: [
    "Bruk dette verktøyet når en oppgave spør om nødvendig dimensjon eller kapasitet ut fra flytespenningen: nødvendig diameter på et rundstål eller rør, høyde på et rektangel, minste IPE-profil, utnyttelse av et gitt tverrsnitt, største moment, eller største last (lastfaktoren fy/σ skalerer alle laster, f.eks. q_maks).",
    "Kriteriet er σ = |N|/A + |M|/W ≤ fy i det mest påkjente snittet. Hent N og M fra solve_structure (det dimensjonerende snittet) først. Enheter: kN, kNm, mm, MPa.",
  ].join(" "),
  inputSchema: DesignInput,
  run(input) {
    try {
      const r = design(input);
      const lines = [
        `Dimensjonert med mekintu. Kriterium: ${r.criterion}, fy = ${input.fy} MPa.`,
        ...(r.required ? [`Nødvendig ${r.required.name} = ${fmt(r.required.value)} ${r.required.unit} (der σ = fy)`] : []),
        ...(r.chosen ? [`Valgt: ${r.chosen.name}: A = ${fmt(r.chosen.A)} mm², W = ${fmt(r.chosen.W)} mm³, σ = ${fmt(r.chosen.sigma)} MPa, utnyttelse ${fmt(r.chosen.utilization * 100)} %`] : []),
        ...(r.check
          ? [
              `σ = ${fmt(r.check.sigma)} MPa, utnyttelse ${fmt(r.check.utilization * 100)} %`,
              ...(r.check.M_max !== undefined ? [`Største moment ved denne N: M_maks = ${fmt(r.check.M_max)} kNm`] : []),
              `Lastfaktor fy/σ = ${fmt(r.check.load_factor)}: alle laster kan skaleres med denne før flytning (f.eks. q_maks = ${fmt(r.check.load_factor)}·q).`,
            ]
          : []),
        ...r.notes,
        EXPLAIN,
      ];
      return text(lines.join("\n"), { status: "ok", ...r });
    } catch (e) {
      const message = e instanceof DesignError ? e.message : String(e);
      return text(`Kunne ikke dimensjonere: ${message}`, { status: "invalid", message });
    }
  },
};

// ---------------------------------------------------------------- load_helper

export const loadTool: ToolDefinition<typeof LoadToolInput> = {
  name: "load_helper",
  title: "Laster: vanntrykk, egenvekt og fordelt last q(x) med resultant",
  description: [
    "Bruk dette verktøyet før solve_structure når lasten må regnes ut: hydrostatic (vanntrykk på en luke eller vegg: intensitet, resultant og angrepspunkt), self_weight (egenvekt q = ρ·g·A og total tyngde), function (fordelt last med vilkårlig intensitet q(s) = Σ c·s^p, f.eks. vind q(z) = 8·z^0,4: resultant og angrepspunkt).",
    "Svaret gir intensitetene som kan settes rett inn i solve_structure (w_start/w_end) når lasten er lineær.",
  ].join(" "),
  inputSchema: LoadToolInput,
  run({ load }) {
    try {
      const r = loadHelper(load);
      const lines = [
        "Regnet med mekintu (eksakt integrasjon).",
        ...r.lines.map((x) => `- ${x.name} = ${fmt(x.value)}${x.unit ? ` ${x.unit}` : ""}${x.formula ? `   [${x.formula}]` : ""}`),
        ...(r.distributed ? [`Til solve_structure: w_start = ${fmt(r.distributed.w_start)}, w_end = ${fmt(r.distributed.w_end)} (${r.distributed.unit}). ${r.distributed.note}`] : []),
        ...r.notes,
        EXPLAIN,
      ];
      return text(lines.join("\n"), { status: "ok", ...r });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return text(`Kunne ikke regne lasten: ${message}`, { status: "invalid", message });
    }
  },
};

// ---------------------------------------------------------------- solve_space_cantilever

export const spaceTool: ToolDefinition<typeof SpaceInput> = {
  name: "solve_space_cantilever",
  title: "Romlig utkrager: bøyning og torsjon (f.eks. vinkelbjelke i horisontalplanet)",
  description: [
    "Bruk dette verktøyet for konstruksjoner i rommet som er fast innspent i én ende, f.eks. en vinkelformet bjelke eller et rørsystem i horisontalplanet med vertikal last: opplagerkrefter og -momenter (bøyemoment og torsjonsmoment), snittkrefter N, V, T og M i elementendene, spenninger σ = M/W og τ = T·r/Ip for sirkulære tverrsnitt og rør, og forskyvninger (enhetslastmetoden med bøyning og torsjon).",
    "Akser: x og y vannrett, z oppover (last nedover er negativ Fz). Lengder i units.length, D og d i mm, E og G i MPa.",
  ].join(" "),
  inputSchema: SpaceInput,
  async run(input, ctx) {
    const denied = await ctx.consumeTask(`space:${hash({ n: input.nodes, f: input.fixed })}`);
    if (denied) return text(denied, { status: "denied", message: denied }, true);
    let r;
    try {
      r = solveSpace(input);
    } catch (e) {
      r = { status: "invalid" as const, message: e instanceof Error ? e.message : String(e) };
    }
    if (r.status === "invalid") return text(`Inputen er ikke gyldig: ${r.message}`, { status: "invalid", message: r.message });
    const F = input.units.force;
    const L = input.units.length;
    const v3 = (v: number[], u: string) => `(${v.map(fmt).join(", ")}) ${u}`;
    const lines = [
      "Løst med mekintu (statisk bestemt; likevekt for hele konstruksjonen).",
      `Innspenningen ${r.reaction.node}: kraft (Fx, Fy, Fz) = ${v3(r.reaction.F, F)}, moment (Mx, My, Mz) = ${v3(r.reaction.M, `${F}${L}`)}`,
      "Snittkrefter i elementendene (N strekk positiv, V skjær, T torsjon, M bøyemoment) og spenninger:",
      ...r.members.flatMap((m) =>
        m.ends.map(
          (e) =>
            `- ${m.id} ved ${e.at}: N = ${fmt(e.N)} ${F}, V = ${fmt(e.V)} ${F}, T = ${fmt(e.T)} ${F}${L}, M = ${fmt(e.M)} ${F}${L}${e.sigma !== undefined ? `, σ_maks = ${fmt(e.sigma)} MPa, τ_maks = ${fmt(e.tau!)} MPa` : ""}`,
        ),
      ),
      ...r.displacements.map((d) => `Forskyvning ${d.node} i ${d.direction}-retning: ${fmt(d.value)} mm (positiv i +${d.direction})`),
      ...r.notes,
      EXPLAIN,
    ];
    return text(lines.join("\n"), { ...r });
  },
};

export const moreTools = [equilibriumTool, sectionTool, strengthTool, designTool, loadTool, spaceTool] as unknown as ToolDefinition[];
