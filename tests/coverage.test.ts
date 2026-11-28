/**
 * De nye beregningene (likevekt av frie legemer, tverrsnitt, fasthetslære, dimensjonering, laster,
 * romlige utkragere, fjærer, forskyvninger og spenninger), kontrollert mot håndregning og mot
 * svarantydninger fra typiske øvingsoppgaver i statikk og fasthetslære.
 */
import { describe, expect, it } from "vitest";
import { design } from "../src/core/design.js";
import { EquilibriumInput, solveEquilibrium } from "../src/core/equilibrium.js";
import { ForceSystemInput, solveForceSystem } from "../src/core/forces.js";
import { LoadInput, loadHelper } from "../src/core/load-helper.js";
import { Model } from "../src/core/schema.js";
import { SectionInput, sectionProperties } from "../src/core/section-props.js";
import { solve } from "../src/core/solver/index.js";
import { SpaceInput, solveSpace } from "../src/core/space.js";
import { StrengthInput, strength } from "../src/core/strength.js";
import { solveStructureModel } from "../server/modules/mechanics/tools.js";
import { DesignInput } from "../src/core/design.js";

const q = (r: { quantities: { name: string; value: number | string }[] }, name: string) => {
  const v = r.quantities.find((x) => x.name === name)?.value;
  if (typeof v !== "number") throw new Error(`mangler ${name}`);
  return v;
};
const eq = (raw: unknown) => {
  const r = solveEquilibrium(EquilibriumInput.parse(raw));
  if (r.status !== "ok") throw new Error(JSON.stringify(r));
  return { ...r, v: (id: string) => r.unknowns.find((u) => u.id === id)!.value };
};

describe("tverrsnittsdata", () => {
  it("sammensatt I-tverrsnitt: arealsenter og Iy med Steiner", () => {
    const r = sectionProperties(
      SectionInput.parse({
        unit: "mm",
        parts: [
          { shape: "rect", b: 180, h: 20, z: 10 },
          { shape: "rect", b: 10, h: 400, z: 220 },
          { shape: "rect", b: 60, h: 40, z: 440 },
        ],
      }),
    );
    expect(r.A).toBeCloseTo(10000, 6);
    expect(r.zc).toBeCloseTo(197.2, 6);
    expect(r.Iy / 1e6).toBeCloseTo(323.5, 0);
    expect(r.Wy_bottom).toBeCloseTo(r.Iy / 197.2, 3);
  });

  it("IPE300 fra mål med hulkiler gir tabellarealet", () => {
    const tf = 10.7;
    const tw = 7.1;
    const fil = (y: number, z: number, ty: 1 | -1, tz: 1 | -1) => ({ shape: "fillet", r: 15, y, z, toward_y: ty, toward_z: tz });
    const r = sectionProperties(
      SectionInput.parse({
        unit: "mm",
        parts: [
          { shape: "rect", b: 150, h: tf, z: tf / 2 },
          { shape: "rect", b: tw, h: 300 - 2 * tf, z: 150 },
          { shape: "rect", b: 150, h: tf, z: 300 - tf / 2 },
          fil(tw / 2, tf, 1, 1),
          fil(-tw / 2, tf, -1, 1),
          fil(tw / 2, 300 - tf, 1, -1),
          fil(-tw / 2, 300 - tf, -1, -1),
        ],
      }),
    );
    expect(r.A).toBeCloseTo(5381, -1);
    expect(r.zc).toBeCloseTo(150, 6);
    expect(r.Iy / 1e6).toBeCloseTo(83.56, 0);
  });

  it("kvadrat på hjørnet: Iy = b⁴/12; hull trekkes fra; rør og profil", () => {
    const sq = sectionProperties(SectionInput.parse({ unit: "mm", parts: [{ shape: "rect", b: 100, h: 100, z: 0, angle_deg: 45 }] }));
    expect(sq.Iy).toBeCloseTo(100 ** 4 / 12, 0);
    expect(sq.z_top).toBeCloseTo(50 * Math.SQRT2, 6);
    const hole = sectionProperties(SectionInput.parse({ unit: "mm", parts: [{ shape: "rect", b: 100, h: 200, z: 100 }, { shape: "rect", b: 50, h: 50, z: 150, hole: true }] }));
    expect(hole.A).toBe(20000 - 2500);
    expect(hole.zc).toBeCloseTo((20000 * 100 - 2500 * 150) / 17500, 9);
    const tube = sectionProperties(SectionInput.parse({ unit: "mm", parts: [{ shape: "circle", D: 60, t: 10, z: 0 }] }));
    expect(tube.Ip).toBeCloseTo((Math.PI * (60 ** 4 - 40 ** 4)) / 32, 3);
    const ipe = sectionProperties(SectionInput.parse({ unit: "mm", parts: [{ shape: "profile", name: "IPE 300" }] }));
    expect(ipe.Iy).toBe(83560000);
    expect(ipe.Wy_top).toBeCloseTo(83560000 / 150, 6);
  });
});

describe("fasthetslære", () => {
  it("strekkforsøk: σ, E og ν fra målinger", () => {
    const r = strength(StrengthInput.parse({ case: "axial", force_unit: "kN", P: 20, section: { D: 10 }, L: 50, dL: 0.122, dD: -0.0083 }));
    expect(q(r, "σ")).toBeCloseTo(254.6, 1);
    expect(q(r, "E") / 1000).toBeCloseTo(104.4, 1);
    expect(q(r, "ν")).toBeCloseTo(0.34, 2);
  });

  it("forspenning med oppvarming", () => {
    const r = strength(StrengthInput.parse({ case: "thermal", force_unit: "kN", alpha: 1.2e-5, L: 4000, E: 210000, section: { A: 50 }, N: 10 }));
    expect(q(r, "δ (for kort)")).toBeCloseTo(3.81, 2);
    expect(q(r, "ΔT nødvendig")).toBeCloseTo(79.4, 1);
  });

  it("skjær: dobbeltskjær i aksling og skjærmodul fra forsøk", () => {
    expect(q(strength(StrengthInput.parse({ case: "shear", force_unit: "kN", V: 3, section: { D: 4 }, planes: 2 })), "τ_middel")).toBeCloseTo(119.4, 1);
    const g = strength(StrengthInput.parse({ case: "shear", force_unit: "kN", V: 12, section: { b: 150, h: 250 }, displacement: 8, thickness: 50 }));
    expect(q(g, "G")).toBeCloseTo(2.0, 6);
  });

  it("torsjon av rør: Ip, T_maks, vridningsvinkel og nødvendig tykkelse", () => {
    const r = strength(StrengthInput.parse({ case: "torsion", force_unit: "kN", tau_y: 200, segments: [{ id: "rør", D: 60, d: 40, L: 1500, G: 81000, T: 5 }] }));
    expect(q(r, "Ip (rør)") / 1e6).toBeCloseTo(1.021, 3);
    expect(q(r, "Ip tynnvegget (rør)") / 1e6).toBeCloseTo(0.982, 3);
    expect(q(r, "T_maks (rør)")).toBeCloseTo(6.81, 2);
    expect(q(r, "φ (rør)")).toBeCloseTo(0.0907, 4);
    const tmin = q(r, "t_min (rør)");
    const d = 60 - 2 * tmin;
    expect((5e6 * 30) / ((Math.PI * (60 ** 4 - d ** 4)) / 32)).toBeCloseTo(200, 6);
  });

  it("krumning og skjev bøyning (to strekklapper gir My og Mz tilbake)", () => {
    expect(q(strength(StrengthInput.parse({ case: "curvature", E: 1200, R: 1000, c: 20 })), "σ_maks")).toBeCloseTo(24, 9);
    const base = { case: "biaxial_bending", force_unit: "kN", Iy: 172.2e6, Iz: 37.7e6, E: 70000 } as const;
    const fwd = strength(StrengthInput.parse({ ...base, My: 30, Mz: -8, points: [{ id: "A", y: 40, z: 140 }, { id: "B", y: -60, z: -151 }] }));
    const sA = q(fwd, "σ (A)");
    const sB = q(fwd, "σ (B)");
    const back = strength(StrengthInput.parse({ ...base, points: [{ id: "A", y: 40, z: 140, strain: sA / 70000 }, { id: "B", y: -60, z: -151, strain: sB / 70000 }] }));
    expect(q(back, "My")).toBeCloseTo(30, 9);
    expect(q(back, "Mz")).toBeCloseTo(-8, 9);
  });

  it("elastisk linje fra polynom: helningen i fri ende", () => {
    const r = strength(StrengthInput.parse({ case: "elastic_line", coefficients: [0, 0, -45, 40, -15, 0, 1], factor: "q0 L^4/(360 EI)" }));
    const phi1 = r.quantities.find((x) => x.name === "φ(1)")!.value as string;
    expect(phi1).toContain("· -24");
    const m1 = r.quantities.find((x) => x.name === "M(1)")!.value as string;
    expect(m1).toMatch(/· 0$/);
  });
});

describe("dimensjonering", () => {
  it("rundstål i strekk, IPE i bøyning, kapasitet og lastfaktor", () => {
    const D = design(DesignInput.parse({ N: 160, fy: 355, section: { type: "round", find: "D" } }));
    expect(D.required!.value).toBeCloseTo(23.96, 2);
    expect(D.chosen!.name).toBe("Ø24");
    const ipe = design(DesignInput.parse({ M: 100, fy: 355, section: { type: "ipe", find: "profile" } }));
    expect(ipe.chosen!.name).toBe("IPE240"); // W = 324 000 mm³ ≥ 100e6/355 = 281 690 mm³; IPE220 har 252 000
    const chk = design(DesignInput.parse({ M: 50, N: 0, fy: 355, section: { type: "given", profile: "IPE200" } }));
    expect(chk.check!.M_max).toBeCloseTo((355 * 19.43e6) / 100 / 1e6, 1);
    expect(chk.check!.load_factor).toBeCloseTo(chk.check!.M_max! / 50, 9);
    const h = design(DesignInput.parse({ M: 10, fy: 30, section: { type: "rectangle", b: 280, find: "h" } }));
    expect((280 * h.required!.value ** 2) / 6).toBeCloseTo(10e6 / 30, 0);
  });
});

describe("lasthjelper", () => {
  it("vind q(z) = 8·z^0,4 over 10 m og vanntrykk på en luke", () => {
    const w = loadHelper(LoadInput.parse({ case: "function", terms: [{ c: 8, p: 0.4 }], from: 0, to: 10 }));
    expect(w.lines.find((x) => x.name === "R")!.value).toBeCloseTo(143.5, 1);
    expect(w.lines.find((x) => x.name === "s_R")!.value).toBeCloseTo(5.83, 2);
    const h = loadHelper(LoadInput.parse({ case: "hydrostatic", g: 9.82, depth: 1, width: 2 }));
    expect(h.lines.find((x) => x.name === "R")!.value).toBeCloseTo(9.82, 9);
    expect(h.lines.find((x) => x.name === "angrepspunkt over bunnen")!.value).toBeCloseTo(1 / 3, 9);
  });
});

describe("likevekt av frie legemer", () => {
  it("kloss på skråplan: kraften som skal til for å dra den oppover (glidning i grensetilstand)", () => {
    const r = eq({
      units: { length: "m", force: "N" },
      bodies: [{ id: "kloss", particle: true }],
      known: [{ id: "W", magnitude: 100, angle_deg: -90 }],
      unknowns: [{ id: "P", type: "force", dir: { angle_deg: 30 } }],
      contacts: [{ id: "plan", normal: { angle_deg: 120 }, mu: 0.3, mode: "impending", motion: { angle_deg: 30 } }],
    });
    expect(r.v("P")).toBeCloseTo(50 + 0.3 * 100 * Math.cos(Math.PI / 6), 9);
    expect(r.v("plan.N")).toBeCloseTo(100 * Math.cos(Math.PI / 6), 9);
  });

  it("kloss i ro: friksjonen holder eller ikke", () => {
    const base = {
      units: { length: "m", force: "N" },
      bodies: [{ id: "kloss", particle: true }],
      known: [{ id: "W", magnitude: 100, angle_deg: -90 }],
      contacts: [{ id: "plan", normal: { angle_deg: 110 }, mu: 0.5 }],
    };
    const holds = eq(base);
    expect(holds.contacts[0]!.status).toBe("holder");
    expect(holds.contacts[0]!.mu_needed).toBeCloseTo(Math.tan((20 * Math.PI) / 180), 9);
    const slides = eq({ ...base, contacts: [{ id: "plan", normal: { angle_deg: 120 }, mu: 0.5 }] });
    expect(slides.contacts[0]!.status).toBe("glir");
    expect(slides.warnings.join(" ")).toMatch(/glir/);
  });

  it("to kabler i et knutepunkt, og kabel som blir slakk", () => {
    const r = eq({
      units: { length: "m", force: "kN" },
      bodies: [{ id: "C", particle: true }],
      known: [{ id: "P", magnitude: 10, angle_deg: -90 }],
      unknowns: [
        { id: "NAC", type: "force", dir: { direction: { dx: -3, dz: 4 } }, sign: "tension" },
        { id: "NBC", type: "force", dir: { direction: { dx: 4, dz: 3 } }, sign: "tension" },
      ],
    });
    expect(r.v("NAC")).toBeCloseTo(8, 9);
    expect(r.v("NBC")).toBeCloseTo(6, 9);
    const slack = eq({
      units: { length: "m", force: "kN" },
      bodies: [{ id: "C", particle: true }],
      known: [{ id: "P", magnitude: 10, angle_deg: -10 }],
      unknowns: [
        { id: "NAC", type: "force", dir: { direction: { dx: -3, dz: 4 } }, sign: "tension" },
        { id: "NBC", type: "force", dir: { direction: { dx: 4, dz: 3 } }, sign: "tension" },
      ],
    });
    expect(slack.warnings.join(" ")).toMatch(/slakk/);
  });

  it("velting: kraften der normalkraften i det ene hjørnet blir null, og glidning", () => {
    const base = {
      units: { length: "m", force: "N" },
      known: [{ id: "W", magnitude: 1000, angle_deg: -90, at: { x: 0.5, z: 1 } }],
      unknowns: [{ id: "P", type: "force", dir: { angle_deg: 0 }, at: { x: 0, z: 1.5 } }],
      contacts: [
        { id: "A", at: { x: 0, z: 0 }, normal: { angle_deg: 90 }, mu: 0.6 },
        { id: "B", at: { x: 1, z: 0 }, normal: { angle_deg: 90 }, mu: 0.6 },
      ],
    };
    // Fire ukjente kontaktkrefter + P = 5, tre likninger: friksjonen fordeles ikke av likevekt alene.
    const tip = eq({ ...base, contacts: base.contacts.map((c) => ({ ...c, mode: "frictionless" as const })), unknowns: [...base.unknowns, { id: "H", type: "force", dir: { angle_deg: 180 }, at: { x: 1, z: 0 } }], conditions: [{ terms: [{ unknown: "A.N" }], equals: 0 }] });
    expect(tip.v("P")).toBeCloseTo((1000 * 0.5) / 1.5, 9);
    const slide = eq({
      units: { length: "m", force: "N" },
      bodies: [{ id: "blokk", particle: true }],
      known: [{ id: "W", magnitude: 1000, angle_deg: -90 }],
      unknowns: [{ id: "P", type: "force", dir: { angle_deg: 0 } }],
      contacts: [{ id: "gulv", normal: { angle_deg: 90 }, mu: 0.6, mode: "impending", motion: { angle_deg: 0 } }],
    });
    expect(slide.v("P")).toBeCloseTo(600, 9);
  });

  it("tau over trommel og to legemer med kraft og motkraft", () => {
    // Tau over en fast trommel (β = 180°): det tunge loddet A (100 N) er i ferd med å synke; hvor lett kan B være?
    const rope = eq({
      units: { length: "m", force: "N" },
      bodies: [
        { id: "A", particle: true },
        { id: "B", particle: true },
      ],
      known: [{ id: "GA", body: "A", magnitude: 100, angle_deg: -90 }],
      unknowns: [
        { id: "TA", type: "force", body: "A", dir: { angle_deg: 90 }, sign: "tension" },
        { id: "TB", type: "force", body: "B", dir: { angle_deg: 90 }, sign: "tension" },
        { id: "GB", type: "force", body: "B", dir: { angle_deg: -90 } },
      ],
      ropes: [{ tight: "TA", slack: "TB", mu: 0.3, wrap_deg: 180 }],
    });
    expect(rope.v("TA")).toBeCloseTo(100, 9);
    expect(rope.v("GB")).toBeCloseTo(100 / Math.exp(0.3 * Math.PI), 9);
    // To klosser oppå hverandre på et glatt gulv, trukket med P i den nederste; øverste holdes av en vegg.
    const two = eq({
      units: { length: "m", force: "N" },
      bodies: [
        { id: "topp", particle: true },
        { id: "bunn", particle: true },
      ],
      known: [
        { id: "W1", body: "topp", magnitude: 100, angle_deg: -90 },
        { id: "W2", body: "bunn", magnitude: 200, angle_deg: -90 },
      ],
      unknowns: [
        { id: "P", type: "force", body: "bunn", dir: { angle_deg: 0 } },
        { id: "vegg", type: "force", body: "topp", dir: { angle_deg: 180 } },
      ],
      contacts: [
        { id: "mellom", between: ["topp", "bunn"], normal: { angle_deg: 90 }, mu: 0.4, mode: "impending", motion: { angle_deg: 180 } },
        { id: "gulv", body: "bunn", normal: { angle_deg: 90 }, mode: "frictionless" },
      ],
    });
    expect(two.v("mellom.N")).toBeCloseTo(100, 9);
    expect(two.v("gulv.N")).toBeCloseTo(300, 9);
    expect(two.v("P")).toBeCloseTo(40, 9);
  });

  it("vektstang om et ledd: netto moment og dreieretning, og hvor en last må flyttes for likevekt", () => {
    const lever = {
      units: { length: "m", force: "kN" },
      moment_about: { x: 2, z: 0 },
      known: [
        { id: "F1", magnitude: 1, angle_deg: -90, at: { x: 0, z: 0 } },
        { id: "F2", magnitude: 2, angle_deg: -90, at: { x: 1, z: 0 } },
        { id: "F5", magnitude: 5, angle_deg: -90, at: { x: 2, z: 0 } },
        { id: "F3", magnitude: 3, angle_deg: -90, at: { x: 3, z: 0 } },
        { id: "F4", magnitude: 1, angle_deg: 90, at: { x: 4, z: 0 } },
      ],
      unknowns: [{ id: "A", type: "force_xz", at: { x: 2, z: 0 } }],
    };
    const no = solveEquilibrium(EquilibriumInput.parse(lever));
    expect(no.status).toBe("not_in_equilibrium");
    if (no.status !== "not_in_equilibrium") throw new Error();
    expect(no.message).toMatch(/netto moment 3 \(legemet dreier mot klokka\)/);
    const moved = eq({ ...lever, unknowns: [...lever.unknowns, { id: "s", type: "position", force: "F5" }] });
    expect(moved.v("s")).toBeCloseTo(0.6, 9);
    expect(moved.v("A.z")).toBeCloseTo(10, 9);
  });

  it("melder når legemet ikke kan være i likevekt, og når det er for mange ukjente", () => {
    const no = solveEquilibrium(
      EquilibriumInput.parse({
        units: { length: "m", force: "N" },
        known: [{ id: "F", magnitude: 10, angle_deg: 0, at: { x: 0, z: 1 } }],
        unknowns: [{ id: "A", type: "force", dir: { angle_deg: 90 }, at: { x: 0, z: 0 } }, { id: "B", type: "force", dir: { angle_deg: 90 }, at: { x: 1, z: 0 } }],
      }),
    );
    expect(no.status).toBe("not_in_equilibrium");
    const many = solveEquilibrium(
      EquilibriumInput.parse({
        units: { length: "m", force: "N" },
        known: [{ id: "F", magnitude: 10, angle_deg: -90, at: { x: 0.5, z: 0 } }],
        unknowns: [{ id: "A", type: "force_xz", at: { x: 0, z: 0 } }, { id: "B", type: "force_xz", at: { x: 1, z: 0 } }],
      }),
    );
    expect(many.status).toBe("indeterminate");
  });
});

describe("romlig utkrager", () => {
  it("vinkelbjelke i horisontalplanet: reaksjoner, torsjon og forskyvning", () => {
    const E = 210000;
    const G = 81000;
    const D = 100;
    const d = 60;
    const r = solveSpace(
      SpaceInput.parse({
        units: { length: "m", force: "kN" },
        nodes: [{ id: "A", x: 0, y: 0, z: 0 }, { id: "B", x: 2, y: 0, z: 0 }, { id: "C", x: 2, y: 1, z: 0 }],
        members: [{ id: "AB", i: "A", j: "B", D, d, E, G }, { id: "BC", i: "B", j: "C", D, d, E, G }],
        fixed: "A",
        loads: [{ node: "C", Fz: -25 }],
        displacements: [{ node: "C", direction: "z" }],
      }),
    );
    if (r.status !== "ok") throw new Error(r.message);
    expect(r.reaction.F[2]).toBeCloseTo(25, 9);
    expect(r.reaction.M[0]).toBeCloseTo(25, 9); // torsjon om AB
    expect(r.reaction.M[1]).toBeCloseTo(-50, 9);
    const atA = r.members.find((m) => m.id === "AB")!.ends[0];
    expect(Math.abs(atA.T)).toBeCloseTo(25, 9);
    expect(atA.M).toBeCloseTo(50, 9);
    const I = (Math.PI * (D ** 4 - d ** 4)) / 64;
    const Ip = 2 * I;
    const F = 25e3;
    const hand = (F * 1000 ** 3) / (3 * E * I) + (F * 2000 ** 3) / (3 * E * I) + ((F * 1000 * 2000) / (G * Ip)) * 1000;
    expect(-r.displacements[0]!.value).toBeCloseTo(hand, 6);
    expect(atA.tau).toBeCloseTo((25e6 * 50) / Ip, 6);
  });
});

describe("kraftsystem: t–n-akser og angrepslinje", () => {
  it("komponenter langs og normalt på et skråplan, og der resultanten krysser x-aksen", () => {
    const r = solveForceSystem(
      ForceSystemInput.parse({
        units: { length: "m", force: "N" },
        forces: [{ id: "W", magnitude: 200, angle_deg: -90 }, { id: "F", magnitude: 100, angle_deg: 0 }],
        axes_angle_deg: 30,
      }),
    );
    if (r.status !== "ok") throw new Error();
    expect(r.resultant.R).toBeCloseTo(223.6, 1);
    expect(Math.abs(r.rotated!.Rn)).toBeCloseTo(223.2, 1);
    const l = solveForceSystem(
      ForceSystemInput.parse({
        units: { length: "m", force: "kN" },
        forces: [{ id: "P1", magnitude: 20, angle_deg: -90, at: { x: 2, z: 3 } }, { id: "P2", magnitude: 30, angle_deg: -90, at: { x: 8, z: 3 } }],
      }),
    );
    if (l.status !== "ok") throw new Error();
    expect(l.line_of_action!.x_at_z0).toBeCloseTo((20 * 2 + 30 * 8) / 50, 9);
  });
});

describe("konstruksjoner: fjær, forskyvninger, forlengelse og spenning", () => {
  const ipe300 = { id: "s", E: 210e9, assumed: false, shape: { type: "profile", name: "IPE300", axis: "strong" } };

  it("utkrager med IPE300: nedbøyning PL³/3EI og σ = M/W", () => {
    const model = Model.parse({
      schemaVersion: 1,
      units: { length: "m", force: "kN" },
      nodes: [{ id: "A", x: 0, y: 0 }, { id: "B", x: 6, y: 0 }],
      members: [{ id: "AB", i: "A", j: "B", kind: "beam", section: "s" }],
      sections: [ipe300],
      supports: [{ node: "A", type: "fixed" }],
      loads: [{ id: "P", type: "point", node: "B", P: 5, angle_deg: -90 }],
    });
    const s = solveStructureModel(model, "https://mekintu.no");
    if (s.status !== "ok") throw new Error();
    expect(s.displacements.quantitative).toBe(true);
    const tip = s.displacements.nodes.find((n) => n.node === "B")!;
    expect(-tip.uz).toBeCloseTo((5000 * 6 ** 3) / (3 * 210e9 * 83.56e-6) * 1e3, 6);
    expect(s.stresses[0]!.sigma_max).toBeCloseTo(30e6 / (83.56e6 / 150), 3);
    expect(s.stresses[0]!.fiber).toBe("top");
  });

  it("fagverksstav: forlengelse NL/EA; bjelke på fjær", () => {
    const truss = Model.parse({
      schemaVersion: 1,
      units: { length: "m", force: "kN" },
      nodes: [{ id: "A", x: 0, y: 0 }, { id: "B", x: 4, y: 0 }],
      members: [{ id: "AB", i: "A", j: "B", kind: "truss", section: "r" }],
      sections: [{ id: "r", E: 210e9, assumed: false, shape: { type: "circle", D: 20, unit: "mm" } }],
      supports: [{ node: "A", type: "pinned" }, { node: "B", type: "roller", angle_deg: 0 }],
      loads: [{ id: "N", type: "point", node: "B", P: 50, angle_deg: 0 }],
    });
    const t = solveStructureModel(truss, "https://mekintu.no");
    if (t.status !== "ok") throw new Error(JSON.stringify(t));
    expect(t.elongations[0]!.dL).toBeCloseTo(((50e3 * 4) / (210e9 * Math.PI * 1e-4)) * 1e3, 6);

    const spring = Model.parse({
      schemaVersion: 1,
      units: { length: "m", force: "kN" },
      nodes: [{ id: "A", x: 0, y: 0 }, { id: "B", x: 3, y: 0 }],
      members: [{ id: "AB", i: "A", j: "B", kind: "beam", section: "s" }],
      sections: [ipe300],
      supports: [{ node: "A", type: "pinned" }],
      springs: [{ node: "B", direction: "y", k: 375 }],
      loads: [{ id: "P", type: "point", node: "B", P: 3, angle_deg: -90 }],
    });
    const r = solve(spring);
    if (r.status !== "ok") throw new Error(JSON.stringify(r));
    expect(r.springs[0]!.force).toBeCloseTo(3000, 6);
    expect(r.springs[0]!.displacement).toBeCloseTo(-3 / 375, 9);
    expect(r.determinacy.classification).toBe("determinate");
  });
});
