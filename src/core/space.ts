/**
 * Romlige utkragere: en trestruktur av rette elementer som er fast innspent i én node (f.eks. en
 * vinkelformet bjelke i horisontalplanet med vertikal last, ø14.5). Statisk bestemt, så alt følger av
 * likevekt: opplagerkrefter og -momenter (bøyning og torsjon), snittkrefter i elementendene, spenninger
 * for sirkulære tverrsnitt (σ = M/W, τ = T·r/Ip) og forskyvninger med enhetslastmetoden:
 * δ = Σ ∫ (M·m/EI + T·t/(G·Ip) + N·n/(EA)) ds (Simpson, eksakt for lineære snittkrefter).
 *
 * Akser: x og y vannrett, z oppover. Lengder i units.length, krefter i units.force, tverrsnitt i mm,
 * E og G i MPa. Internt N og mm.
 */
import { z } from "zod";
import { ForceUnit, LengthUnit } from "./schema.js";

const Num = z.number().refine(Number.isFinite, { error: "Må være et endelig tall." });
const Pos = Num.refine((v) => v > 0, { error: "Må være større enn null." });

export const SpaceInput = z.strictObject({
  units: z.strictObject({ length: LengthUnit, force: ForceUnit }),
  nodes: z.array(z.strictObject({ id: z.string().min(1), x: Num, y: Num, z: Num })).min(2),
  members: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        i: z.string().min(1),
        j: z.string().min(1),
        D: Pos.optional().describe("Ytre diameter i mm (sirkulært tverrsnitt eller rør)."),
        d: Num.min(0).default(0).describe("Indre diameter i mm (0 for massivt)."),
        E: Pos.optional().describe("Elastisitetsmodul i MPa."),
        G: Pos.optional().describe("Skjærmodul i MPa."),
      }),
    )
    .min(1),
  fixed: z.string().min(1).describe("Noden som er fast innspent."),
  loads: z
    .array(
      z.strictObject({
        node: z.string().min(1),
        Fx: Num.default(0),
        Fy: Num.default(0),
        Fz: Num.default(0).describe("Vertikal, positiv oppover (en last nedover er negativ)."),
        Mx: Num.default(0),
        My: Num.default(0),
        Mz: Num.default(0),
      }),
    )
    .min(1),
  displacements: z
    .array(z.strictObject({ node: z.string().min(1), direction: z.enum(["x", "y", "z"]) }))
    .default([])
    .describe("Forskyvninger som skal regnes ut (krever D, E og G på alle elementer)."),
});
export type SpaceInput = z.infer<typeof SpaceInput>;

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3) => Math.hypot(...a);

export interface MemberEnd {
  at: string;
  /** T er positiv etter høyrehåndsregelen om elementaksen (fra innspenningen og utover), virkningen fra den ytre delen. */
  N: number;
  V: number;
  T: number;
  M: number;
  sigma?: number;
  tau?: number;
}

export type SpaceOutcome =
  | {
      status: "ok";
      reaction: { node: string; F: V3; M: V3 };
      members: { id: string; from: string; to: string; length: number; ends: [MemberEnd, MemberEnd] }[];
      displacements: { node: string; direction: string; value: number }[];
      notes: string[];
    }
  | { status: "invalid"; message: string };

const LEN = { mm: 1, cm: 10, m: 1000 } as const;
const FOR = { N: 1, kN: 1e3, MN: 1e6 } as const;

export function solveSpace(input: SpaceInput): SpaceOutcome {
  const l = LEN[input.units.length];
  const f = FOR[input.units.force];
  const pos = new Map<string, V3>(input.nodes.map((n) => [n.id, [n.x * l, n.y * l, n.z * l]]));
  if (pos.size !== input.nodes.length) return { status: "invalid", message: "To noder har samme id." };
  if (!pos.has(input.fixed)) return { status: "invalid", message: `Innspenningen «${input.fixed}» er ikke en node.` };
  for (const m of input.members) if (!pos.has(m.i) || !pos.has(m.j)) return { status: "invalid", message: `${m.id}: ukjent node.` };
  if (input.members.length !== input.nodes.length - 1) return { status: "invalid", message: "Konstruksjonen må være et tre fra innspenningen (antall elementer = antall noder − 1), ellers er den ikke statisk bestemt." };

  // Orienter elementene fra innspenningen og utover.
  const parent = new Map<string, { member: (typeof input.members)[number]; from: string }>();
  const seen = new Set([input.fixed]);
  const queue = [input.fixed];
  while (queue.length) {
    const n = queue.shift()!;
    for (const m of input.members) {
      const other = m.i === n ? m.j : m.j === n ? m.i : undefined;
      if (!other || seen.has(other)) continue;
      seen.add(other);
      parent.set(other, { member: m, from: n });
      queue.push(other);
    }
  }
  if (seen.size !== pos.size) return { status: "invalid", message: "Ikke alle noder henger sammen med innspenningen." };
  const inSubtree = (node: string, root: string) => {
    for (let n: string | undefined = node; n; n = parent.get(n)?.from) if (n === root) return true;
    return false;
  };
  const loads = input.loads.map((ld) => {
    if (!pos.has(ld.node)) throw new Error(`Last i ukjent node ${ld.node}`);
    return { node: ld.node, r: pos.get(ld.node)!, F: mul([ld.Fx, ld.Fy, ld.Fz], f), M: mul([ld.Mx, ld.My, ld.Mz], f * l) };
  });
  const resultantBeyond = (root: string, s: V3) => {
    let F: V3 = [0, 0, 0];
    let M: V3 = [0, 0, 0];
    for (const ld of loads) {
      if (!inSubtree(ld.node, root)) continue;
      F = add(F, ld.F);
      M = add(M, add(cross(sub(ld.r, s), ld.F), ld.M));
    }
    return { F, M };
  };
  const rA = pos.get(input.fixed)!;
  const all = resultantBeyond(input.fixed, rA);
  const notes: string[] = [];

  const sectionOf = (m: (typeof input.members)[number]) => {
    if (!m.D) return undefined;
    const A = (Math.PI * (m.D ** 2 - m.d ** 2)) / 4;
    const I = (Math.PI * (m.D ** 4 - m.d ** 4)) / 64;
    return { A, I, Ip: 2 * I, r: m.D / 2 };
  };
  const members = [...parent.entries()].map(([child, { member, from }]) => {
    const a = pos.get(from)!;
    const b = pos.get(child)!;
    const L = norm(sub(b, a));
    const e = mul(sub(b, a), 1 / L);
    const sec = sectionOf(member);
    const endAt = (node: string, s: V3): MemberEnd => {
      const { F, M } = resultantBeyond(child, s);
      const N = dot(F, e);
      const T = dot(M, e);
      const V = norm(sub(F, mul(e, N)));
      const Mb = norm(sub(M, mul(e, T)));
      return {
        at: node,
        N: N / f,
        V: V / f,
        T: T / (f * l),
        M: Mb / (f * l),
        ...(sec ? { sigma: Math.abs(N) / sec.A + (Mb * sec.r) / sec.I, tau: (Math.abs(T) * sec.r) / sec.Ip } : {}),
      };
    };
    return { id: member.id, from, to: child, length: L / l, ends: [endAt(from, a), endAt(child, b)] as [MemberEnd, MemberEnd], member, a, e, L, sec };
  });

  const displacements: { node: string; direction: string; value: number }[] = [];
  for (const req of input.displacements) {
    if (!pos.has(req.node)) return { status: "invalid", message: `Forskyvning i ukjent node ${req.node}.` };
    const dHat: V3 = req.direction === "x" ? [1, 0, 0] : req.direction === "y" ? [0, 1, 0] : [0, 0, 1];
    const rq = pos.get(req.node)!;
    let delta = 0;
    for (const m of members) {
      if (!inSubtree(req.node, m.to)) continue;
      if (!m.sec || !m.member.E || !m.member.G) return { status: "invalid", message: `${m.id}: D, E og G trengs for forskyvningen.` };
      const { E, G } = m.member;
      const integrand = (t: number) => {
        const s = add(m.a, mul(m.e, t));
        const { F, M } = resultantBeyond(m.to, s);
        const mv = cross(sub(rq, s), dHat);
        const N = dot(F, m.e);
        const n = dot(dHat, m.e);
        const T = dot(M, m.e);
        const tt = dot(mv, m.e);
        const Mb = sub(M, mul(m.e, T));
        const mb = sub(mv, mul(m.e, tt));
        return dot(Mb, mb) / (E * m.sec!.I) + (T * tt) / (G * m.sec!.Ip) + (N * n) / (E * m.sec!.A);
      };
      delta += (m.L / 6) * (integrand(0) + 4 * integrand(m.L / 2) + integrand(m.L));
    }
    displacements.push({ node: req.node, direction: req.direction, value: delta });
  }
  if (members.some((m) => !m.sec)) notes.push("Uten D regnes ikke spenninger eller forskyvninger.");
  notes.push("Sirkulære tverrsnitt: samme I om alle akser, Ip = 2I. Skjærdeformasjon er neglisjert.");
  return {
    status: "ok",
    reaction: { node: input.fixed, F: mul(all.F, -1 / f), M: mul(all.M, -1 / (f * l)) },
    members: members.map(({ id, from, to, length, ends }) => ({ id, from, to, length, ends })),
    displacements,
    notes,
  };
}
