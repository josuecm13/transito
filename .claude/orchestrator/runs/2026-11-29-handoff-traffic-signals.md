# Handoff — Traffic signals (next session)

Paste the prompt below into a new session started inside `transito/`. Source of truth for state:
`.claude/orchestrator/runs/2026-11-29-h1-traffic-signals.md`.

## Prompt

```
/orchestrator

Continúa el sistema de tráfico (señales + simulador headless). Lee primero
.claude/orchestrator/runs/2026-11-29-handoff-traffic-signals.md y
.claude/orchestrator/runs/2026-11-29-h1-traffic-signals.md, y specs/traffic/README.md.
Verifica contra el código cualquier afirmación en la que se apoye el plan antes de usarla.

Estado: las tarjetas 1-3 están hechas y verificadas (controlador de señales, colocación en
cruces, simulador headless con monitor de invariantes). Falta la tarjeta 4 y después E.

Tarjeta 4 (siguiente): overlay de depuración con el estado de cada semáforo, cabezas de
semáforo visibles en el mundo, y compuerta de peatones: los peatones del grafo de caminata
(src/plugins/pedestrians.ts, src/sim/follower.ts, aristas 'crossing' de src/world/walk-graph.ts)
deben esperar en rojo y cruzar solo en walk. Hoy los peatones no conocen las señales.
Plugin de tráfico: crea el simulador con createTrafficSim sobre WorldDataKey (streets.graph),
lo avanza con el paso fijo (src/sim/fixed-step.ts) y respeta pausa y el contrato de teardown
de sectores (src/ecs/sector-host.ts).

Después E: autos IA. Requiere un grafo de carriles que no existe; es una base nueva, no un
parche. Empieza con un spec y un plan antes de código y consúltalo con el director.

Modelo: el director aprobó Opus para los implementers de esta función (override por llamada;
.claude/agents/implementer.md sigue en sonnet). Verifier, scout y fixer siguen en haiku.
No avances a E hasta que 1-4 pasen sus verificaciones.

Reglas que siguen vigentes: el orquestador no implementa; toda prueba guardia se rompe a
propósito y se ve fallar antes de contarla; las preguntas abiertas de abajo son del director,
no las decidas; no hagas commit ni push salvo que se pida; presupuesto de RAM (CLAUDE.md global):
máximo 2 agentes, 1 pesado; pruebas de una en una con
node --max-old-space-size=1536 --test --test-timeout=120000 <archivo>; un solo dev server,
arrancado por la sesión principal; no dejes servidores ni procesos vivos.
```

## Verified state (2026-11-29)

- Nothing from this feature is committed (last commit `be39646`). New and changed files are
  uncommitted: `specs/traffic/{README.md,signals.yaml,scenarios.yaml}`, `src/sim/signals.ts`,
  `src/sim/traffic-sim.ts`, `src/sim/traffic-invariants.ts`, `src/sim/traffic-scenarios.ts`,
  `src/world/traffic-spec.ts`, `src/world/traffic-junctions.ts`, `tools/run-traffic-sim.ts`,
  `package.json` (script `traffic:sim` only), `tests/{signals,traffic-spec,traffic-junctions,traffic-sim,traffic-scenarios}.test.ts`,
  plus `docs/reports/traffic-risk-analysis.html` (risk deck, 20 slides).
- Also uncommitted but unrelated: debug-mode fog (`src/plugins/debug-mode.ts`,
  `src/plugins/pause-menu.ts`, `src/sim/debug-fog.ts`, `tests/debug-fog.test.ts`; key F toggles fog in debug).
- Run it: `npm run traffic:sim -- --scenario act1-baseline` (about 8 s, exit 1 on any violation).
- Act 1 real numbers: 666 graph nodes, 221 junctions, 7 placed signals (all avenue/local,
  plan `avenue_side`, 76 s cycle, crosswalk true); no collectors, no avenue/avenue crossings;
  16 avenue/alley junctions have no rule so no light.
- Tests green at handoff: traffic-sim 13, traffic-scenarios 7, traffic-spec 15, signals 10,
  traffic-junctions 10, architecture 1; typecheck clean.

## Decisions already taken
- Placement: rules by street class + coordinate overrides (`specs/traffic/signals.yaml`); override drift fails loudly (`validateOverrides`).
- Scope order: A + D first (done), then E (AI cars).
- Rule classes are exactly the graph classes `avenue | collector | local | alley`.
- A rule's class pair is the class of approach groups 0 and 1 (documented in the README).
- Pedestrian phase is exclusive (all vehicle groups red). Parallel crossing can come later.
- `plan: none` + `crosswalk: true` = unsignalled zebra, crosswalk always walk, no vehicle gating.
- Every phase ends with all_red (3.0 s default); walk starts only after an all_red gap.

## Open questions for the director (undecided; do not decide for them)
1. Demand numbers right? 10/6/3/1 veh/min per arm (avenue/collector/local/alley), 0.5 veh/s discharge on green (half on yellow), 2 ped/min per crosswalk.
2. Rule for the 16 avenue/alley junctions? Overrides in `signals.yaml` stay empty until the director picks real junctions.
3. Junction with 5+ arms: needs its own plan (sim errors today; none in Act 1).
4. Signals with `crosswalk: false` still run the pedestrian phase; should they skip it?
5. Is 7 signals for Act 1 what was expected?
6. Should `.claude/agents/implementer.md` move to Opus permanently?

## Known gaps / not verified
- No browser check of the debug fog (F2, then F, O, T, F2) or of the risk deck navigation/print layout.
- CLI `tools/run-traffic-sim.ts` is not covered by tsconfig (separate tsc run passed).
- Traffic is H1; the CLAUDE.md "current milestone" still says H0.
