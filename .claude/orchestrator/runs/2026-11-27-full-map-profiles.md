# 2026-11-27 — Whole-isthmus population from section profiles

Source of truth for the section generator: `runs/2026-11-26-street-section-generator.md`.
Branch `main`, HEAD `b1c662b`, tree clean at start (verified `git status --short` empty).

## OUTCOME
The director can fly the full isthmus in the game (`/?play&spawn=tito-home`, Tab) and see enclosed
neighbourhoods, each from its own section profile; no raw rectangles, no gray gaps.

## Director override (recorded here; CLAUDE.md and story files NOT edited)
CLAUDE.md limits detail to the active act's zone. For this run the director wants the WHOLE map
populated with street networks and buildings, if feasible. Scope: streets, blocks, buildings,
ports, density ONLY. No missions, characters, landmarks or story for acts 2-6; no new gameplay
systems. Act 1 stays the playable act.

## Verified inherited claims (2026-11-27)
| Claim | Result |
|---|---|
| main, clean tree, HEAD 420ffb1/b1c662b | OK (HEAD b1c662b, status empty) |
| only `el-corredor` has a profile | OK (`section_profiles:` has one entry, world.yaml L185) |
| airport, costa-del-este `style: formal` | OK (L230, L242) |
| world.yaml `street_styles.districts` lists whole isthmus | DIFFERS: lists only 3 land districts (tito-corridor, costa-del-este, airport) of the ACTIVE area; the rest of the isthmus lives elsewhere (sectors.yaml / isthmus bake) — card 0 inventories it |
| `frontage_lots` still La Carpio | OK (L205-224, labelled) |

## Card 0 result (scout, verified by orchestrator against world.yaml / slice.ts / generate.ts / before render)
Isthmus 6000x8000 m, 48 km2 on a 1 km grid, 10 districts, 7 land sectors (`sectors.yaml`).
**Structural finding (verified):** streets/blocks/buildings are generated ONLY inside `active_area.rect`
(x 4000-6000, y 0-4000): `sliceWorld` (slice.ts L31) and `generateStreets` clip to it; the sector
`tier` is data nobody reads. Outside the rect the game shows land-cover ground; the proc isthmus
(before render) paints urban fill but no streets. So "populate the whole map" = (1) profiles AND
(2) letting the street/city pipeline run per sector beyond the active rect (budget -> lazy sector load).
| district | sector / tier | style now | km2 | reference fragment |
|---|---|---|---|---|
| tito-corridor | corredor/full | section (el-corredor) | ~5 | torrijos-carter (done) |
| costa-del-este | corredor/full | formal (active-rect overlap only) | ~2 | costa-del-este (+Santa Ana) |
| airport | corredor/full | formal, realism exempt | ~2 | none |
| city-core (3 cities) | ciudad/blocks + corredor bayfront | none | ~5 | casco-viejo (old quarter) |
| colon | limon/blocks | none | ~5 | none |
| pacific-locks | ribera+ciudad/blocks | none | ~4 | none |
| canal-central | corte/silhouette | none | ~3 | none |
| jungle-ridge, gatun-lake, sea | silhouette / water | none | no streets by design | portobelo-bahia (cove only) |
Before render: `/tmp/transito-scout/map-before.png` (1200x1600, 5 m/px; render 6.9 s gen + 1.3 s). No Act 1 zoom flag in render-isthmus.ts.
**Archetype proposal (6):** A dense-informal-hills (done) · B waterfront-gated (costa-del-este) · C historic-grid
(city-core old quarter) · D urban-grid mid-rise (city-core bayfront, ciudad, pacific-locks) · E port-industrial
(colon, pacific-locks port side) · F airport-service (airport) · G village (canal-central, optional).
No streets in jungle/lake/sea (by design: "no gray gaps" is about built areas). No reference for E, F, G:
derive from nearest measured with labelled adjustments, not silently.

## Director addition (2026-11-27, during step 0)
"Investigate real Panama: where the skyscrapers should be placed against the geometry, how roads should be composed, the type of avenues and streets, the angle, the elevation, bridges, roundabouts, parks."
Scope impact: profiles gain measured sections beyond street geometry: tall-building placement vs street/coast
geometry (height distribution, distance to avenue/coast, tower footprint), avenue cross-section by class,
street angle, elevation/slope, bridges (spans, clearance, where), roundabouts (count, radius, which junction
classes), parks (share, size, where). Numbers only, no real geometry in repo. Engine = the heavy slot; it waits
for card 1c (tests running) to finish. Light scout inventories what is already measured first.

## What is already measured vs the director's list (scout, card 0b; claims to spot-check before planning on them)
| topic | state | gap |
|---|---|---|
| tower heights | only costa-del-este (~3 buildings, p50 242 m: NOT usable) and samaria; all other fragments height coverage 0; authored ranges only (costa-del-este 20-60 m) | no tall share, no tower footprint -> web research + OSM levels |
| avenue cross-sections | authored street_profiles/hierarchy; OSM class mix per fragment | no OSM-class -> width map, no lanes/medians |
| street angles | families only for el-corredor | per-archetype families to measure |
| elevation | per-fragment slope p50/p90, macro probe | one table per archetype |
| bridges | authored landmarks + crossing rule; no deck geometry | spans/clearance/count to research; generator has no deck |
| roundabouts | NOTHING; generator and road spec do not support them (0 grep hits) | measure (OSM junction=roundabout) AND a generator feature card |
| parks | land_use fractions are inputs; fragments have POI counts only | area share per archetype |
Cards that follow: (R) web research of Panama urban rules (general-purpose sonnet, light, running) ->
(E) engine session, ONE heavy slot after 1c: import small fragments for city-core bayfront/obarrio,
punta-pacifica/paitilla, colon, tocumen airport edge; street-analyst measures roads, roundabouts,
bridges, parks, slope.  New generator features (roundabouts, bridges/decks, tower placement) = section-generator
cards AFTER the numbers exist; any new gameplay-free scope only.

## Director messages mid-run (2026-11-27)
1. "I have an imported segment of panama city in my geospatial app." -> found by orchestrator in the engine: area `df082f58` "Santa Ana"
   (8.9593, -79.5358; 2950 buildings, 1254 roads; already pinned in world.yaml as the costa-del-este realism reference, NOT a registered
   fragment). Also registered: casco-viejo (San Felipe, 389 bldgs). Use Santa Ana as the Panama-City sample; analyst takes 800 m
   windows inside it (no new import). Engine profile note: I first started a NEW Colima profile `engine` (4 GiB) and found an empty DB;
   the director's data lives in the default profile volume. Stopped the `engine` profile; the default (official) one is now up. Delete
   the empty `engine` profile at close (`colima delete -p engine`, mine, empty).
2. "When generating them, make a lower poly version as an optimization, so far away in the view what is loaded is the minified version. Do you agree?"
   -> AGREED (answered in chat). It is step 5 of the plan (LOD / lazy sector loading). Card L: per-sector LOD (full, mid = merged
   footprints/simplified streets, far = silhouette blocks); build on the existing map LOD (commit 901cf3d) and sector tiers
   (`sectors.yaml`, today data nobody reads); distance switching with hysteresis; LOD output must be deterministic and Chrome=Node
   (dmath); budgets measured per LOD. Starts after the first non-Act-1 section exists to measure.

## Measured Panama City numbers (E1; clipped, n in the JSONs) and what they mean for the profiles
- Windows -> archetypes: casco = historic grid (orthogonal 4/94 deg, blocks p50 4096 m2, levels p50 2, 584 bldg/km2, 0 avenues);
  dense-lowrise = urban-grid-lowrise (1422 bldg/km2, cover 0.45, footprint p50 239 m2, levels p50 2, 25.7 km street/km2, blocks p50 4292 m2);
  avenue-corridor + north-residential = avenue-midrise (avenues 30-44% of street length, ~80-110 m apart, 2-3 lanes per carriageway,
  levels p50 3, 5 direction families); bayfront = waterfront (55% of avenue length within 15 deg of parallel to the coast, green share 0.122,
  trunk 25%); hillside = slope only (slope p50 18.9%, street grade p90 10.2%; only 13 blocks, unusable for block stats).
- OSM `trunk`/`secondary` are used for ordinary arterials: map OSM classes onto the generated classes + avenue (14-24 m), not 1:1.
- TOWERS NOT MEASURABLE: 8 of 2952 buildings tall (0.27%); OSM levels max 40; tall footprint p50 1891 m2; 34 m from an avenue (p50) vs 109 m
  for a random building; 197 m from coast vs 470 m. The tower rule will be AUTHORED from the sourced research (band between the coast avenue
  and the first parallel avenue, 22-40 m from the trunk, 70-135 m from the coast; tiers 215-285 m on the Balboa row, 168-181 m second row),
  labelled `authored`, the weak measured direction as support. Default = go (decision D-T, for the report).
- Roundabouts: the engine drops junction tags; geometry inference n=4 (island radius 9.8-19 m), FLAGGED, not a measurement.
  Bridges/tunnels: tags not stored; only a crossing proxy (34 unconnected crossings in the avenue-corridor window).
  Real tags need an engine change (adapter reads junction/bridge/tunnel/layer) or an Overpass count; the engine is another repo: propose, do not edit.
  Default: authored canal-bridge values from the research (spans 344/420/530 m, clearance 61/80/75 m); roundabouts authored (radius 10-20 m) at
  avenue crossings, labelled.
- Fingerprint (card 1a): the dense-lowrise window (Panama City; 99% levels tagged) passes the old threshold (>=1000/km2 AND >=8%), but the
  director asked for a San Miguelito reference and its footprint p50 (239 m2) is row buildings, not informal houses. FORK for the director.
  Until decided the corridor fill stays `provisional`.

## Causeway (director message: "investigate how to add the Causeway there") — investigation done, verified in part
Amador causeway today = only authored data: `routes.causeway` (3 points, x1350-1600, y200-450, ~300 m road) + `islands: causeway-islands`
(~250 m ring) in world.yaml L60/L144; NOT in the game (game spec uses generated roads only; area is ~2.5 km west of the Act 1 rect and in sector
`ciudad`). Verified by orchestrator: `isPlayableLand` (slice.ts L72) ignores `spec.islands`, so island ground is not playable and routes
are clipped to the active rect. Needs a LAND RIBBON (a road over sea is refused by guard `transport-crosses-water-only-on-bridges`).
Options: (a) authored land strip + route, `isPlayableLand` accepting islands, road inside a loaded sector (M-L); (b) generated causeway feature
in the proc pipeline (L-XL, touches bake codec + guards). Recommendation: (a) in two steps, after the first non-Act-1 sector loads (same
prerequisite as the city-core sector). Ribbon >= 40 m wide (20 m grid cells erase thin land); deck level 0.3-1 m for coast_tolerance;
4 lanes + bike path ~ 24 m carriageway + 4 m path (research, sourced). Scope: geography only (road, strip, island hub); no story/boats.
Stale refs noted (not fixed): 12-sectors doc L139 says "trial 3" (it is trial 4); specs/map/refs/overlay.svg causeway polyline at y 7550-7800.

## Plan
0 inventory + before render · 1 debt (fingerprint, fixture, fill merge) · 2 profiles · 3 convert
districts one at a time · 4 stitch · 5 budgets. Every card ends with a picture.

## Cards
| Card | Agent · model | Outcome | Fix rounds |
|---|---|---|---|
| 0. Inventory + before render | scout · haiku | done, verified (see above); one artefact: it did not clear /tmp/transito-scout | 0 |
| 0b. Existing-measurement inventory | scout · haiku | done; claims spot-check pending | 0 |
| R. Real Panama urban rules (web) | general-purpose · sonnet | running | — |
| E1. Panama City measurement (6 windows of Santa Ana + casco) | street-analyst · sonnet | done; orchestrator spot-checked 2 JSONs (tall n=8, 0 mentions of banned sample, keys present). Outputs in /tmp/transito-scout/sample-pc-*.json (casco, dense-lowrise, avenue-corridor, bayfront, hillside, north-residential, whole-area-tall) | 0 |
| C. Causeway investigation | general-purpose · sonnet | done, key claim verified (see section) | 0 |
| 1b. Swap La Carpio fixture -> torrijos-carter | implementer · sonnet | done, verified (street-metrics 5/5, reference-sectors 6/6, sector-slice 5/5, tsc 0, fixture la-carpio.json deleted, torrijos-carter.json added; 3 mutations in the report). Findings: unclipped overstates only +9% (intersections) / +16% (street km) on this sector, not 20-50%; `npm run references` (tools/reference-sectors.mjs) still fetches mode=filter and would overwrite the clipped numbers (ticket candidate); realism never exercises the corridor band (section district), so no band was tested; la-carpio fragment yamls + 12 `data_quality` sentences "(see la-carpio)" remain until regenerated (director call to delete) | 0 |
| P2a. Profile schema + 4 profiles + bind 3 districts | implementer · sonnet | done, verified (section-profile 26/26, sector-slice 5/5 = [790,1860], tsc 0, 0 mentions of the banned sample in sections/, 4 profiles on disk). Binding NOT applied: adding city-core/colon/pacific-locks to world.yaml changed Act 1 (934/1966) because `generate.ts` ~L208 `sectionDistricts` counts profiles whose district has no cell in the rect and `buildFrame` (region.ts L39) then drops grid borders at x=4000/y=0. One-line filter `districtBox(spec, pr.district, rect) !== undefined` is the fix, goes to the generator card; binding saved at /tmp/transito-p2a/world.binding-proposal.yaml. Measured: ciudad-avenues (2 windows), pacific-waterfront, casco-historic-grid; derived: colon-lowrise (labelled stand-in, port-industrial pending); authored: towers (pacific-waterfront), roundabouts, bridges. Open: casco is a sub-area of city-core, needs a district split to bind | 0 |
| 1c. Merge parcels + frontage-lots into profile `fill` | implementer · sonnet | done, verified by orchestrator: section-profile 17/17, sector-slice 5/5 ([790,1860]), tsc 0, `git status` = the 8 files the report lists; hashes e8e0633c/d746d181 per agent's /tmp script (not pinned in repo tests). `fill.provisional:true` in el-corredor.json; `blockout.districts.tito-corridor` removed; profile+blockout for one district is an error. 16 mutations in the report. | 0 |
| (debt found) walk-graph tests 13, 14 red | — | PRE-EXISTING: orchestrator reproduced on `git stash` of HEAD (same 2 red). Tangent: proposed ticket candidate with the walkIslands/Interamericana note; not fixed here | — |

## Status at the end of this working session (run still OPEN)
Done: 0, 0b, R, E1, 1b, 1c, P2a, S1, S2 (city-core built outside Act 1, one profile, ports to Act 1, Act 1 bit-identical).
Not done: 1a (fingerprint, awaiting director fork), colon / pacific-locks / costa-del-este / airport conversions, towers + roundabouts +
bridges generator features, causeway, casco split from city-core, LOD / lazy sector loading (budgets missed), stitching + loading the
sectors in the game, Chrome=Node full-map hash in a real browser, full-isthmus after render. Nothing is loaded in the game yet for non-Act-1
sectors: the director cannot yet fly the full map. Honest: the whole-map outcome is NOT reached.

## Lessons
(to fill at close, max 3 lines)
| S1. city-core built by the section generator outside the Act 1 rect | section-generator · sonnet | done and verified by orchestrator (sector-build 16/16, sector-slice 5/5 = [790,1860] unchanged, section-platform 3/3, tsc 0; PNG `/tmp/transito-scout/city-core-vs-proc.png` LOOKED AT). **Visual verdict: NOT acceptable yet.** Tests pass, picture does not: the sector reads as diagonal stripes (parallel avenues ~89 m apart, almost no cross streets: intersections 160/km2 = 35% of the profile's 458, elongation 2.9 vs 1.9), covers a smaller footprint than the proc urban fill (1.78 vs the pale area), buildings are scattered boxes (no rows/towers). Budget misses: streets+city 1.15-1.4 s (>1 s), 1781 edges (>1500). Agent findings I accept after reading the code paths named: the frame filter is a no-op, the real Act 1 fix is `act1Profiles` in src/world/sector-build.ts (guarded, mutation red); walk prune drops 4.3% of nodes (compromise); platform perturbation test did NOT catch an alley-median `Math.exp` path (gap, unproven Chrome=Node there). Corrected my claim: game-spec rect is x 3588-5450, y 562-3610, not 4000-6000 | 0 |
| S2. city-core visual fix: cross streets, frontage rows | section-generator · sonnet (resumed) | done, verified (sector-build 17/17, sector-slice 5/5 [790,1860], section-platform 4/4, tsc 0; PNG `city-core-v1-vs-v2.png` LOOKED AT). Better: rows of buildings along frontages, cross streets, intersections 390/km2 (85% of profile), elongation 2.06 (in band). **Still not "believable Panama City":** reads as diagonal bands with irregular, jittered cross streets (no orthogonal grid like the real Santa Ana / casco windows), some empty block interiors, coverage 0.285 vs 0.364. Budgets MISSED: 2008 edges, 1.56 s (Act 1: 237+204 ms); LOD cut proposed (mid: drop alley layer -335 edges; far: avenues+collectors+outline). Footprint cause: not a defect: town `la-ciudad` target_km2 1.8 vs district 5 (needs a spec/bake decision). Frontage fill derived, `provisional`. New guard: no platform Math in section/ (source scan) | 1 |

## Infra log
Engine, API, PostGIS and Colima default stopped 2026-11-27 09:39 after E1/1b; the empty `engine` Colima profile deleted. Nothing of this run is running (checked: no docker, no :58000).
