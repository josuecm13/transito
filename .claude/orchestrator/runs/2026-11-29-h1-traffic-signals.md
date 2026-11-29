# 2026-11-29 — Traffic: signals + headless simulator, then AI cars

**Goal (director):** traffic lights defined in data; headless simulator that can be stepped and asserted; 3 s all-red clearance before a conflicting approach turns green; some intersections have a zebra crossing with its own walk phase. Then E (AI cars).

**Approved (director, 2026-11-29):** A (rules + coordinate overrides, `specs/traffic/signals.yaml`) + D (signals + headless sim, abstract queues), then E (AI cars) after D's invariants are green. Risk deck: `docs/reports/traffic-risk-analysis.html`.

**Note:** traffic is H1; current milestone is H0. Director asked for it explicitly.

## Verified facts (scout report checked against source)
- No traffic/crosswalk code exists (grep over src).
- Junction = graph node of degree >= 3 (`walk-graph.ts:24`); `StreetNetwork.graph` exposes nodes/edges via `WorldDataKey`; edges carry `cls`, `width`, `sidewalk`.
- Walk graph already has `crossing` edges at junctions; pedestrians have no notion of signals.
- Spec parsing is hand-written (`Reader`, `parseWorldSpec`); tests are `node --test tests/**/*.test.ts`.

## Cards
| Card | Agent · model | Outcome | Fix rounds |
|---|---|---|---|
| 1 spec + pure signal controller (3 s all-red, ped phase) | implementer · sonnet | done, verified (20/20 incl. architecture, typecheck clean, all_red=0 mutation re-run by orchestrator: 6 fail then green) | 0 |
| 2 junction detection + rule placement + orphan-override validator | implementer · sonnet | done, verified (31/31, typecheck clean, frame-exclusion mutation re-run by orchestrator: red then green). Act 1: 221 junctions, 7 signals | 0 |
| 3 headless sim + scenarios + invariants | implementer · opus | done, verified (all test files green, CLI exit 0 with 0 violations, all_red=0 mutation re-run by orchestrator: red then green) | 0 |
| 4 debug overlay, signal heads, pedestrian gating | implementer · sonnet | not started | |
| E (later) lane graph + AI cars | TBD | gated on cards 1-4 green | |

## Open items
- Walk-graph crossing edges at signalised junctions need pedestrian gating (card 4).
