// Card 3a: the El Corredor section profile (specs/map/sections/el-corredor.json) loads and every validation rule fires.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadSectionProfiles, parseSectionProfile, parseWorldSpec, WorldSpecError, withSectionFill } from '../src/world/spec.ts';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const yaml = read('specs/map/world.yaml');
const spec = parseWorldSpec(yaml);
const FILE = 'specs/map/sections/el-corredor.json';
const text = read(FILE);

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** Problems of a copy of the real profile after `mut` broke it. */
const problemsOf = (mut: (p: J) => void): string[] => {
  const p = JSON.parse(text) as J;
  mut(p);
  return parseSectionProfile(JSON.stringify(p), spec).problems;
};
const expectProblem = (mut: (p: J) => void, why: RegExp): void => {
  const probs = problemsOf(mut);
  assert.ok(probs.some((m) => why.test(m)), `expected ${why}, got: ${JSON.stringify(probs)}`);
};

test('the real profile is referenced from world.yaml, loads and validates with no problems', () => {
  // ciudad-avenues, colon-lowrise and pacific-waterfront are bound for the sector builds (run 2026-11-27, cards S1 and D2): listed here,
  // no street_styles entry, so Act 1 does not build them (src/world/sector-build.ts act1Profiles). One profile per district.
  assert.deepEqual(spec.sectionProfiles, {
    'el-corredor': FILE,
    'ciudad-avenues': 'specs/map/sections/ciudad-avenues.json',
    'colon-lowrise': 'specs/map/sections/colon-lowrise.json',
    'pacific-waterfront': 'specs/map/sections/pacific-waterfront.json',
  });
  assert.deepEqual(parseSectionProfile(text, spec).problems, []);
  const loaded = loadSectionProfiles(spec, read);
  assert.equal(loaded['el-corredor']!.district, 'tito-corridor');
  assert.ok(JSON.stringify(JSON.parse(text)).indexOf('[[') < 0, 'no coordinates');
});

test('calibration reference is San Miguelito (torrijos-carter) and no range lists a la-carpio fragment', () => {
  const p = JSON.parse(text) as J;
  assert.equal(p.provenance.reference_fragment, 'torrijos-carter');
  for (const [k, v] of Object.entries(p.range as J)) {
    assert.ok(!(v.fragments as string[]).some((f) => f.startsWith('la-carpio')), `range.${k} lists a la-carpio fragment`);
  }
});

test('loader: a profile whose id differs from its world.yaml key is rejected', () => {
  const bad = { ...spec, sectionProfiles: { other: FILE } };
  assert.throws(() => loadSectionProfiles(bad, read), (e: unknown) => e instanceof WorldSpecError && /does not match section_profiles key/.test(e.message));
});

test('required fields', () => {
  for (const k of ['id', 'district', 'provenance', 'boundary', 'ports', 'network', 'blocks', 'range', 'fill']) {
    expectProblem((p) => { delete p[k]; }, new RegExp(`${k}: required field missing`));
  }
});

test('p10 <= p50 <= p90 for every percentile quantity', () => {
  expectProblem((p) => { p.network.segment_length_m.p10 = 999; }, /network\.segment_length_m: expected p10 <= p50 <= p90/);
  expectProblem((p) => { p.network.min_junction_angle_deg.p90 = 1; }, /network\.min_junction_angle_deg: expected p10 <= p50 <= p90/);
  expectProblem((p) => { p.blocks.area_m2.p50 = 1e9; }, /blocks\.area_m2: expected p10 <= p50 <= p90/);
  expectProblem((p) => { p.blocks.elongation.p50 = 0; }, /blocks\.elongation: expected p10 <= p50 <= p90/);
});

test('openings: integers, 0 <= min <= max <= 2', () => {
  const why = /boundary\.openings: expected integers 0 <= min <= max <= 2/;
  expectProblem((p) => { p.boundary.openings.max = 3; }, why);
  expectProblem((p) => { p.boundary.openings = { min: 2, max: 1 }; }, why);
  expectProblem((p) => { p.boundary.openings.max = 1.5; }, why);
  expectProblem((p) => { p.boundary.openings.min = -1; }, why);
});

test('orientation shares are in (0, 1] and sum to at most 1', () => {
  expectProblem((p) => { p.network.orientation_families[0].share = 0; }, /orientation_families\[0\]\.share: must be in \(0, 1\]/);
  expectProblem((p) => { p.network.orientation_families[0].share = 1.2; }, /orientation_families\[0\]\.share: must be in \(0, 1\]/);
  expectProblem((p) => { p.network.orientation_families[0].share = 0.9; }, /shares sum to .* expected <= 1/);
});

test('junction_mix shares sum to 1 (+-0.01)', () => {
  expectProblem((p) => { p.network.junction_mix.t = 0.7; }, /junction_mix: dead_end \+ t \+ x must sum to 1/);
  assert.deepEqual(problemsOf((p) => { p.network.junction_mix.t += 0.005; }), [], 'inside the tolerance');
});

test('the district must exist in the spec', () => {
  expectProblem((p) => { p.district = 'nowhere'; }, /district: unknown district "nowhere"/);
});

test('ports: class must be a street class of the spec, width > 0', () => {
  expectProblem((p) => { p.ports.default_class = 'residential'; }, /ports\.default_class: expected one of/);
  expectProblem((p) => { p.ports.width_m = 0; }, /ports\.width_m: expected a number > 0/);
});

test('no negative or non-numeric numbers', () => {
  expectProblem((p) => { p.network.street_km_per_km2 = -1; }, /street_km_per_km2: must be a finite number >= 0/);
  expectProblem((p) => { p.range.street_km_per_km2.min = -5; }, /range\.street_km_per_km2\.min: must be a finite number >= 0/);
  expectProblem((p) => { p.network.intersections_per_km2 = 'many'; }, /network\.intersections_per_km2: expected a number/);
  const nan = text.replace('"street_km_per_km2": 19.51', '"street_km_per_km2": NaN');
  assert.notEqual(nan, text);
  assert.ok(parseSectionProfile(nan, spec).problems.some((m) => /JSON syntax/.test(m)));
});

test('style: informal was retired: it fails and names the section profile as the replacement', () => {
  const broken = yaml.replace(/^( {6}style:) section$/m, '$1 informal');
  assert.notEqual(broken, yaml, 'mutation did not apply');
  assert.throws(
    () => parseWorldSpec(broken),
    (e: unknown) => e instanceof WorldSpecError && e.problems.some((m) => /tito-corridor\.style/.test(m) && /retired/.test(m) && /section profile/.test(m)),
  );
});

test('style: section without a section profile for that district fails clearly', () => {
  const noProfile = { ...spec, sectionProfiles: {} };
  assert.throws(
    () => loadSectionProfiles(noProfile, read),
    (e: unknown) => e instanceof WorldSpecError && e.problems.some((m) => /tito-corridor/.test(m) && /style: section needs a section profile/.test(m)),
  );
  assert.ok(loadSectionProfiles(spec, read)['el-corredor'], 'with the profile it loads');
});

// ------------------------------------------------------------------ fill: the section's own building fill

test('fill: the real profile carries its fill, flagged provisional with a note, and never names the banned sample', () => {
  const f = (JSON.parse(text) as J).fill;
  assert.equal(f.method, 'frontage-lots');
  assert.equal(f.provisional, true);
  assert.equal(f.note, 'fingerprint pending a measured Panama sample, see run file 2026-11-27-full-map-profiles');
  assert.ok(!/carpio/i.test(text), 'the profile file does not name the banned sample');
});

test('fill: a bad or missing block reports clear errors (method, ranges, frontage_lots shape)', () => {
  expectProblem((p) => { delete p.fill; }, /fill: required field missing/);
  expectProblem((p) => { p.fill = 5; }, /fill: expected an object/);
  expectProblem((p) => { p.fill.method = 'lots'; }, /fill\.method: expected "parcels" or "frontage-lots"/);
  expectProblem((p) => { p.fill.method = 'parcels'; }, /fill\.frontage_lots: only valid with method "frontage-lots"/);
  expectProblem((p) => { delete p.fill.frontage_lots; }, /fill\.frontage_lots: missing section/);
  expectProblem((p) => { delete p.fill.lot; }, /fill\.lot: expected a number/);
  expectProblem((p) => { p.fill.lot = 0; }, /fill\.lot: must be > 0/);
  expectProblem((p) => { p.fill.fill = 1.5; }, /fill\.fill: must be in \[0, 1\]/);
  expectProblem((p) => { p.fill.fill = -0.1; }, /fill\.fill: must be in \[0, 1\]/);
  expectProblem((p) => { p.fill.footprint = [16, 8]; }, /fill\.footprint: expected 0 < min <= max/);
  expectProblem((p) => { p.fill.footprint = [8, 30]; }, /fill\.footprint: max 30 must be < lot 22/);
  expectProblem((p) => { p.fill.height = [10, 4]; }, /fill\.height: expected 0 < min <= max/);
  expectProblem((p) => { p.fill.height = [4, 5]; }, /fill\.height: \[4, 5\] holds no whole 3 m storey/);
  expectProblem((p) => { p.fill.setback = -1; }, /fill\.setback: must be >= 0/);
  expectProblem((p) => { p.fill.angle = 'x'; }, /fill\.angle: expected a number/);
  expectProblem((p) => { p.fill.speed = 3; }, /fill\.speed: unknown key/);
  expectProblem((p) => { delete p.fill.frontage_lots.depth; }, /fill\.frontage_lots\.depth: missing section/);
  expectProblem((p) => { p.fill.frontage_lots.width.median = 0; }, /fill\.frontage_lots\.width\.median: must be >= 1/);
  expectProblem((p) => { p.fill.frontage_lots.coverage = 2; }, /fill\.frontage_lots\.coverage: must be in \[0, 1\]/);
  expectProblem((p) => { p.fill.frontage_lots.jitter = { rotation: -1, offset: 1 }; }, /fill\.frontage_lots\.jitter: rotation and offset must be >= 0/);
  expectProblem((p) => { p.fill.provisional = 'yes'; }, /fill\.provisional: expected true or false/);
  expectProblem((p) => { delete p.fill.note; }, /fill\.note: required when fill\.provisional is true/);
  // A negative angle is a legal lot-grid rotation (the formal costa-del-este uses -8): not caught by the generic >= 0 rule.
  assert.deepEqual(problemsOf((p) => { p.fill.angle = -8; }), []);
});

test('fill: a district that has a section profile AND a blockout.districts entry is a validation error (one source)', () => {
  const both = parseWorldSpec(yaml.replace(
    /^ {4}airport: {8}\{ lot: 70/m,
    "    tito-corridor: { lot: 22, footprint: [8, 16], height: [4, 10], setback: 4, fill: 0.75, angle: 12 }\n    airport:        { lot: 70",
  ));
  assert.ok(both.blockout.districts['tito-corridor'], 'the mutated yaml carries the entry');
  assert.throws(
    () => loadSectionProfiles(both, read),
    (e: unknown) => e instanceof WorldSpecError && e.problems.some((m) => /blockout\.districts\.tito-corridor/.test(m) && /only source/.test(m)),
  );
  assert.throws(() => withSectionFill(both, loadSectionProfiles(spec, read)), (e: unknown) => e instanceof WorldSpecError && /only source/.test(e.message));
  assert.equal(spec.blockout.districts['tito-corridor'], undefined, 'the real world.yaml has no such entry');
});

test('fill: withSectionFill puts the profile fill where deriveCity and isCityBlock read it; a section district needs no blockout entry', async () => {
  const { isCityBlock } = await import('../src/world/streets/city.ts');
  const filled = withSectionFill(spec, loadSectionProfiles(spec, read));
  const d = filled.blockout.districts['tito-corridor']!;
  const f = (JSON.parse(text) as J).fill;
  assert.equal(d.method, 'frontage-lots');
  assert.equal(d.lot, f.lot);
  assert.deepEqual(d.footprint, f.footprint);
  assert.equal(d.frontageLots!.coverage, f.frontage_lots.coverage);
  assert.equal(isCityBlock(filled, { district: 'tito-corridor' }), true);
  assert.equal(isCityBlock(spec, { district: 'tito-corridor' }), false, 'without the profile fill it is not a city block');
  assert.deepEqual(Object.keys(filled.blockout.districts).sort(), ['airport', 'city-core', 'colon', 'costa-del-este', 'pacific-locks', 'tito-corridor'], 'every listed profile brings its fill (the sector profiles too; re-baselined 2026-11-27, card D2: colon and pacific-locks are listed)');
});

// ------------------------------------------------------------------ P2a: the four Panama City profiles + optional blocks

const DIR = 'specs/map/sections';
const FILES = readdirSync(new URL(`../${DIR}`, import.meta.url)).filter((f) => f.endsWith('.json')).sort();
const WATERFRONT = JSON.parse(read(`${DIR}/pacific-waterfront.json`)) as J;
const CITY = JSON.parse(read(`${DIR}/ciudad-avenues.json`)) as J;
const mutOf = (base: J, mut: (p: J) => void): string[] => {
  const p = JSON.parse(JSON.stringify(base)) as J;
  mut(p);
  return parseSectionProfile(JSON.stringify(p), spec).problems;
};
const expectOn = (base: J, mut: (p: J) => void, why: RegExp): void => {
  const probs = mutOf(base, mut);
  assert.ok(probs.some((m) => why.test(m)), `expected ${why}, got: ${JSON.stringify(probs)}`);
};

test('every file in specs/map/sections loads directly: id = file name, no problems, numbers only, no banned sample', () => {
  assert.deepEqual(FILES, ['casco-historic-grid.json', 'ciudad-avenues.json', 'colon-lowrise.json', 'el-corredor.json', 'pacific-waterfront.json']);
  for (const f of FILES) {
    const t = read(`${DIR}/${f}`);
    const res = parseSectionProfile(t, spec);
    assert.deepEqual(res.problems, [], f);
    assert.equal(res.profile!.id, f.replace(/\.json$/, ''), `${f}: id matches the file name`);
    assert.ok(t.indexOf('[[') < 0, `${f}: no coordinates`);
    assert.ok(!/carpio/i.test(t), `${f}: does not name the banned sample`);
    assert.ok(!/avenida|calle |balboa/i.test(t.replace(/research notes[^"]*/g, '')), `${f}: no street name outside the research citation`);
    assert.equal(res.profile!.fill.provisional, f === 'el-corredor.json' || f === 'ciudad-avenues.json' ? true : undefined, `${f}: only the corridor fill and the city-core frontage fingerprint (run 2026-11-27 S2) are provisional`);
  }
});

/**
 * world.yaml with the three district profiles bound as districts of the Act 1 spec (section_profiles: + street_styles.districts.<id>:
 * style: section). Only ciudad-avenues is listed in the real world.yaml (a sector build, no street_styles entry); the other two are
 * added here. Note for the generator: binding city-core in street_styles would make the Act 1 build lay a section on the 39 grid cells of
 * city-core inside the Act 1 rect (921 edges instead of 790); src/world/sector-build.ts act1Profiles keeps Act 1 to the profiles
 * bound in street_styles, so the real world.yaml binds city-core as a section profile only.
 */
const BOUND: Record<string, [string, string, number]> = { 'ciudad-avenues': ['city-core', 'ciudad-avenues', 0.02], 'colon-lowrise': ['colon', 'colon-lowrise', 0.03], 'pacific-waterfront': ['pacific-locks', 'pacific-waterfront', 0.12] };
const boundYaml = (): string => {
  const missing = Object.keys(BOUND).filter((id) => !yaml.includes(`  ${id}: ${DIR}/${id}.json\n`));
  let y = yaml.replace('  el-corredor: specs/map/sections/el-corredor.json\n', '  el-corredor: specs/map/sections/el-corredor.json\n' + missing.map((id) => `  ${id}: ${DIR}/${id}.json\n`).join(''));
  const entries = Object.values(BOUND).map(([d, id, park]) => `    ${d}:\n      style: section\n      land_use: { park: ${park}, court: 0 }\n      realism: exempt\n      realism_reason: "${id} is measured from Panama City windows; no sector frozen in street-metrics.yaml."\n`).join('');
  y = y.replace('    costa-del-este:\n      style: formal', entries + '    costa-del-este:\n      style: formal');
  assert.notEqual(y, yaml, 'binding did not apply');
  return y;
};

test('the three district profiles can be bound in world.yaml (spec accepts districts with no cell in the active rect); casco stays unbound', () => {
  const bound = parseWorldSpec(boundYaml());
  const loaded = loadSectionProfiles(bound, read);
  for (const [id, [d]] of Object.entries(BOUND)) {
    assert.equal(bound.streetStyles.districts[d]?.style, 'section', `${d} style`);
    assert.equal(loaded[id]!.district, d);
  }
  assert.deepEqual(Object.keys(withSectionFill(bound, loaded).blockout.districts).sort(), ['airport', 'city-core', 'colon', 'costa-del-este', 'pacific-locks', 'tito-corridor']);
  assert.ok(!Object.values(bound.sectionProfiles ?? {}).some((f) => /casco-historic-grid/.test(f)), 'casco is not listed in section_profiles');
  assert.equal((JSON.parse(read(`${DIR}/casco-historic-grid.json`)) as J).district, 'city-core');
  assert.equal((JSON.parse(read(`${DIR}/colon-lowrise.json`)) as J).provenance.kind, 'derived');
  assert.match((JSON.parse(read(`${DIR}/colon-lowrise.json`)) as J).provenance.note, /Panama City window used as a stand-in for Colón: no Colón sample; port-industrial adjustments pending/);
});

test('loader: two listed profiles for one district are rejected (casco cannot join city-core)', () => {
  const bound = parseWorldSpec(boundYaml());
  const both = { ...bound, sectionProfiles: { ...bound.sectionProfiles, 'casco-historic-grid': `${DIR}/casco-historic-grid.json` } };
  assert.throws(
    () => loadSectionProfiles(both, read),
    (e: unknown) => e instanceof WorldSpecError && e.problems.some((m) => /ciudad-avenues and casco-historic-grid both name district "city-core"|casco-historic-grid and ciudad-avenues both name district "city-core"/.test(m)),
  );
});

test('optional blocks: el-corredor is valid without them; the new profiles carry the right ones', () => {
  const corr = JSON.parse(text) as J;
  for (const k of ['avenues', 'parks', 'elevation', 'towers', 'roundabouts', 'bridges']) assert.equal(corr[k], undefined, `el-corredor has no ${k}`);
  assert.deepEqual(parseSectionProfile(text, spec).problems, []);
  assert.deepEqual(Object.keys(WATERFRONT).filter((k) => ['avenues', 'parks', 'elevation', 'towers', 'roundabouts', 'bridges'].includes(k)).sort(), ['avenues', 'bridges', 'elevation', 'parks', 'roundabouts', 'towers']);
  assert.equal(WATERFRONT.towers.provenance, 'authored');
  assert.ok(WATERFRONT.towers.note.includes('research notes 2026-11-27 + weak measured direction (n=8)'));
  assert.equal(CITY.elevation.steep_zone.source, 'pc-hillside');
});

test('optional blocks: provenance, n and source rules', () => {
  expectOn(WATERFRONT, (p) => { delete p.parks.provenance; }, /parks\.provenance: expected measured or derived or authored/);
  expectOn(WATERFRONT, (p) => { p.parks.provenance = 'guessed'; }, /parks\.provenance: expected/);
  expectOn(WATERFRONT, (p) => { delete p.parks.n; }, /parks\.n: required for provenance measured/);
  expectOn(WATERFRONT, (p) => { p.parks.n = 12; }, /parks\.small_n_flag: n=12 is below 20/);
  assert.deepEqual(mutOf(WATERFRONT, (p) => { p.parks.n = 12; p.parks.small_n_flag = true; }), []);
  expectOn(WATERFRONT, (p) => { p.parks.provenance = 'derived'; }, /parks\.n: only for provenance measured|parks\.note: required for provenance derived/);
  expectOn(WATERFRONT, (p) => { p.parks.source = '8.95,-79.53'; }, /parks\.source: expected sample labels only/);
  expectOn(WATERFRONT, (p) => { p.parks.source = 'avenida-balboa'; }, /parks\.source: expected sample labels only/);
  expectOn(WATERFRONT, (p) => { delete p.parks.source; }, /parks\.source: expected sample labels only/);
  expectOn(WATERFRONT, (p) => { p.towers.provenance = 'measured'; }, /towers\.provenance: expected authored/);
  expectOn(WATERFRONT, (p) => { delete p.towers.note; }, /towers\.note: required for provenance authored/);
  expectOn(WATERFRONT, (p) => { p.towers.note = 'invented'; }, /towers\.note: must cite "research notes 2026-11-27 \+ weak measured direction \(n=8\)"/);
  expectOn(WATERFRONT, (p) => { p.towers.n = 8; }, /towers\.n: only for provenance measured/);
  expectOn(WATERFRONT, (p) => { p.bridges.provenance = 'measured'; }, /bridges\.provenance: expected authored/);
  expectOn(WATERFRONT, (p) => { p.roundabouts.provenance = 'derived'; }, /roundabouts\.provenance: expected authored/);
});

test('optional blocks: unknown keys are rejected inside every new block', () => {
  for (const [k, sub] of [['avenues', null], ['parks', null], ['elevation', null], ['towers', null], ['roundabouts', null], ['bridges', null], ['towers', 'placement'], ['towers', 'measured_direction'], ['avenues', 'spacing_m'], ['avenues', 'carriageway_width_m']] as const) {
    expectOn(WATERFRONT, (p) => { (sub ? p[k][sub] : p[k]).speed = 3; }, new RegExp(`${k}${sub ? `\\.${sub}` : ''}\\.speed: unknown key`));
  }
  expectOn(CITY, (p) => { p.elevation.steep_zone.extra = 1; }, /elevation\.steep_zone\.extra: unknown key/);
});

test('optional blocks: avenues, parks and elevation value rules', () => {
  expectOn(WATERFRONT, (p) => { p.avenues.share_of_street_length = 1.5; }, /avenues\.share_of_street_length: expected a number in \[0, 1\]/);
  expectOn(WATERFRONT, (p) => { delete p.avenues.share_of_street_length; }, /avenues\.share_of_street_length: required field missing/);
  expectOn(WATERFRONT, (p) => { p.avenues.spacing_m.p10 = 999; }, /avenues\.spacing_m: expected p10 <= p50 <= p90/);
  expectOn(WATERFRONT, (p) => { p.avenues.lanes_per_carriageway = { '2': 0.5 }; }, /avenues\.lanes_per_carriageway: shares sum to 0\.500/);
  expectOn(WATERFRONT, (p) => { p.avenues.lanes_per_carriageway = { x: 1 }; }, /lanes_per_carriageway\.x: lane count must be an integer/);
  expectOn(WATERFRONT, (p) => { p.avenues.carriageway_width_m = { min: 14, max: 7 }; }, /avenues\.carriageway_width_m: expected \[min, max\] with 0 < min <= max/);
  expectOn(WATERFRONT, (p) => { p.avenues.dual_carriageway_share = 2; }, /avenues\.dual_carriageway_share: expected a number in \[0, 1\]/);
  expectOn(WATERFRONT, (p) => { p.avenues.parallel_to_coast_share = -0.1; }, /parallel_to_coast_share: must be a finite number >= 0|parallel_to_coast_share: expected a number in \[0, 1\]/);
  expectOn(WATERFRONT, (p) => { p.parks.green_share = 1.2; }, /parks\.green_share: expected a number in \[0, 1\]/);
  expectOn(WATERFRONT, (p) => { p.parks.feature_area_m2.p50 = 1e9; }, /parks\.feature_area_m2: expected p10 <= p50 <= p90/);
  expectOn(WATERFRONT, (p) => { p.elevation.slope_percent.p50 = 99; }, /elevation\.slope_percent: expected p10 <= p50 <= p90/);
  expectOn(WATERFRONT, (p) => { p.elevation.street_grade_percent.p50 = 99; }, /elevation\.street_grade_percent: expected p50 <= p90/);
  expectOn(WATERFRONT, (p) => { delete p.elevation.height_m; }, /elevation\.height_m: required quantity missing/);
  expectOn(CITY, (p) => { p.elevation.steep_zone.source = 'ancon-hill-road'; delete p.elevation.steep_zone.n; }, /steep_zone\.n: expected an integer >= 1/);
});

test('optional blocks: towers, roundabouts and bridges value rules', () => {
  expectOn(WATERFRONT, (p) => { p.towers.height_m = [169, 170]; }, /towers\.height_m: \[169, 170\] holds no whole 3 m storey/);
  expectOn(WATERFRONT, (p) => { p.towers.height_m = [285, 168]; }, /towers\.height_m: expected \[min, max\]/);
  expectOn(WATERFRONT, (p) => { p.towers.footprint_m2 = [3400, 900]; }, /towers\.footprint_m2: expected \[min, max\]/);
  expectOn(WATERFRONT, (p) => { p.towers.share_of_buildings = 2; }, /towers\.share_of_buildings: expected a number in \[0, 1\]/);
  expectOn(WATERFRONT, (p) => { p.towers.placement.cluster = 'anywhere'; }, /towers\.placement\.cluster: expected "coast-avenue-band"/);
  expectOn(WATERFRONT, (p) => { p.towers.placement.distance_to_coast_m = [135, 70]; }, /towers\.placement\.distance_to_coast_m: expected \[min, max\]/);
  expectOn(WATERFRONT, (p) => { p.towers.placement.min_spacing_m = 0; }, /towers\.placement\.min_spacing_m: expected a number > 0/);
  expectOn(WATERFRONT, (p) => { delete p.towers.placement; }, /towers\.placement: required object/);
  expectOn(WATERFRONT, (p) => { p.towers.measured_direction.small_n_flag = false; }, /measured_direction\.small_n_flag: expected|small_n_flag: n=8 is below 20/);
  expectOn(WATERFRONT, (p) => { p.roundabouts.junction_classes = [['avenue', 'boulevard']]; }, /roundabouts\.junction_classes\[0\]: expected a pair of avenue, collector, local, alley/);
  expectOn(WATERFRONT, (p) => { p.roundabouts.junction_classes = []; }, /roundabouts\.junction_classes: expected a non-empty list/);
  expectOn(WATERFRONT, (p) => { p.roundabouts.island_radius_m = [20, 10]; }, /roundabouts\.island_radius_m: expected \[min, max\]/);
  expectOn(WATERFRONT, (p) => { delete p.roundabouts.per_km2; }, /roundabouts\.per_km2: expected a number/);
  expectOn(WATERFRONT, (p) => { p.bridges.span_m = [0, 400]; }, /bridges\.span_m: expected \[min, max\]/);
  expectOn(WATERFRONT, (p) => { p.bridges.clearance_m = 'high'; }, /bridges\.clearance_m: expected \[min, max\]/);
  expectOn(WATERFRONT, (p) => { p.towers.height_m = [-168, 285]; }, /towers\.height_m\[0\]: must be a finite number >= 0/);
});

test('provenance.kind: derived needs a note; unknown kinds are rejected', () => {
  expectOn(CITY, (p) => { p.provenance.kind = 'invented'; }, /provenance\.kind: expected measured, derived, authored/);
  expectOn(CITY, (p) => { p.provenance.kind = 'derived'; delete p.provenance.note; }, /provenance\.note: required when provenance\.kind is derived/);
});

// ------------------------------------------------------------------ D2: avenues without a measured spacing

test('avenues: spacing_m without lanes_per_carriageway is a clear error; lanes without spacing_m is valid (colon: one lone way, no avenue layer)', () => {
  expectOn(CITY, (p) => { delete p.avenues.lanes_per_carriageway; }, /avenues\.lanes_per_carriageway: required when spacing_m is given/);
  assert.deepEqual(mutOf(CITY, (p) => { p.avenues.lanes_per_carriageway = { '2': 1 }; }), []);
  const colon = JSON.parse(read(`${DIR}/colon-lowrise.json`)) as J;
  assert.equal(colon.avenues.spacing_m, undefined, 'colon-lowrise measures no avenue spacing (a lone way in its window)');
  assert.deepEqual(mutOf(colon, () => {}), []);
});
