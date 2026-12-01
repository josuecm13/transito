# Semáforos (traffic signals)

Datos en `signals.yaml`; los lee `src/world/traffic-spec.ts` (estricto: claves desconocidas, tiempos
inválidos o fases en conflicto fallan con una lista de problemas). El controlador puro vive en
`src/sim/signals.ts`. Las `rules` y `overrides` se asocian al mapa en `src/world/traffic-junctions.ts`
(ver "Cruces y colocación").

## Esquema

- `defaults`: `yellow`, `all_red` (por defecto **3.0 s**), `pedestrian_walk`, `pedestrian_clear`.
  Todos en segundos; `all_red` >= 0, los demás > 0. Un plan puede repetir esas claves para cambiarlas.
- `plans.<nombre>`:
  - `groups`: grupos de aproximación (`ns`, `ew`, ...), cada uno con `conflicts: [otros grupos]`.
    El conflicto se trata como simétrico.
  - `phases`: lista ordenada. Fase vehicular: `{ groups: [...], green, yellow? }`. Fase peatonal:
    `{ pedestrian: true }` (todos los vehículos en rojo; los cruces peatonales cruzan en walk).
    Una fase vehicular no puede poner en verde dos grupos en conflicto.
- `rules`: `{ between: [clase, clase], plan: <nombre|none>, crosswalk: true|false }`. Clases: exactamente
  las del grafo de calles: avenue, collector, local, alley. (Los tipos de ruta de `world.yaml`, como
  highway/arterial/road, no son clases de regla: el grafo no los distingue; se rechazan al parsear.)
- `overrides`: `{ at: [x, y], tolerance: m, plan?: <nombre|none>, crosswalk?: bool }` (al menos uno de
  `plan` o `crosswalk`).

## Reglas duras del controlador

1. Cada fase termina con `all_red` (todos en rojo). Un grupo en conflicto pasa a verde solo cuando el
   anterior lleva en rojo >= `all_red` s.
2. Dos grupos en conflicto nunca están en verde/amarillo a la vez.
3. Peatones: `walk` solo con todos los grupos en rojo y tras el hueco `all_red`; `clear` termina antes
   de cualquier verde vehicular, y el `all_red` siguiente corre después del `clear`.

Ciclo de una fase vehicular: green, yellow, all_red. De una peatonal: walk, clear, all_red.

## Cruces y colocación (`src/world/traffic-junctions.ts`)

- **Cruce** = nodo del grafo de calles con >= 3 aproximaciones. Solo cuentan aristas que no son `frame`
  (costa, límite, borde de área, conectores): un nodo cuyas aristas son solo frame, o que tiene 2 calles
  reales + 1 frame, no es cruce. Aristas paralelas o a menos de 10 grados cuentan como una aproximación.
- **Grupos** (`groupApproaches`): 4 brazos, los opuestos (1.º+3.º, 2.º+4.º por ángulo) forman un grupo;
  T, los dos brazos más cercanos a opuestos forman el grupo de paso y el tercero es el grupo de acceso;
  5+ brazos: un grupo por brazo (respaldo documentado; nunca dos brazos en verde a la vez). El grupo 0 es el
  principal (mayor clase, luego más brazos, luego menor ángulo) y corresponde al primer grupo del plan
  (p. ej. `avenue` en `avenue_side`), el 1 al segundo.
- **Par de clases de una regla** = clase del grupo 0 y del grupo 1 (no "las dos aristas más altas": una
  avenida con calle lateral es avenue/local, no avenue/avenue). El par no tiene orden.
- **Overrides**: por coordenada, el cruce más cercano dentro de `tolerance`; pisan `plan` y/o `crosswalk` de la
  regla. Un override sin cruce dentro de la tolerancia, o dos overrides sobre el mismo cruce, son problemas
  de `validateOverrides` (guardia contra deriva: las calles son procedurales y cambiar el generador mueve
  cruces; debe fallar, no ignorarse).
- Se coloca una entrada solo si el resultado tiene plan o cruce peatonal.

## Prioridad y control (`priority`, `src/world/traffic-priority.ts`)

Sección opcional de `signals.yaml`. Sin ella, las `rules` por par de clases colocan los semáforos como antes. Con ella,
`classifyJunctions` decide el control de cada cruce y `placeSignals` solo da plan a los cruces con control `signal`.

- **Raíces** (`roots`): ids de rutas de `world.yaml` (hoy `interamericana`, `transistmica`). Sus aristas llevan `routeId`; la
  vía raíz siempre es la principal (`through`) y nunca recibe pare. Una ruta nueva se agrega a la lista, sin cambiar código.
  Un componente de calles que ninguna raíz toca usa su clase más alta solo para medir saltos; no cuenta como raíz.
- **Vía principal** de un cruce: el grupo que lleva una raíz; luego mayor clase, mayor demanda
  (`demand.arrivals_per_min` sumada por brazo), menos saltos desde la raíz (BFS) y menor ángulo. Los demás brazos son la vía menor.
- **Control**, el primero que cumple: `none` (ambos lados local o menor y la principal no es raíz); `signal` (principal avenida y
  la menor >= `signal_min_class`, o >= `root_signal_min_class` si la principal es raíz); `all-way-stop` (clases iguales, la
  principal no es raíz y la parte de demanda de la menor >= `all_way_ratio`); `yield` (un solo brazo menor, `yield_class_gap`
  clases por debajo y demanda <= `yield_max_arm_demand`); `stop` en los demás casos.
- **Separación mínima** (`min_signal_spacing`, m): dos semáforos nunca quedan más cerca. De un grupo cercano conserva el semáforo el
  más fuerte (más demanda, luego más brazos, luego menor id de nodo); los demás se deciden de nuevo sin semáforo (pare para la
  vía menor). Act 1 pasó de 7 a 4 semáforos (los cinco de la Interamericana a menos de 110 m quedaron en dos).
- Cada aproximación recibe `through | stop | yield | signal | free`. Cruce peatonal: solo en `signal` y `all-way-stop`,
  según la regla de clases. Las señales de pare y ceda aún no se dibujan; los semáforos que sobreviven sí.
- **Valores provisionales.** Vienen de la práctica de EE. UU. (propuesta MUTCD de pare en todos los sentidos, ~40 % de la vía menor),
  no del Reglamento de Tránsito de Panamá (Decreto Ejecutivo 640 de 2006). Se ajustan con los conteos por mundo.

## Demanda y simulación headless (`src/sim/traffic-sim.ts`)

Simulador sin render: colas abstractas (conteos), no autos en el mapa. Lo corre `npm run traffic:sim`.

- `demand` (obligatorio, claves exactas):
  - `arrivals_per_min`: vehículos/min que llegan a **un brazo** según su clase; las cuatro clases del grafo,
    cada una > 0. La cola de un grupo recibe la suma de sus brazos.
  - `saturation_flow`: vehículos/s que salen de **un brazo** mientras su grupo está en verde (> 0).
  - `yellow_discharge`: fracción de `saturation_flow` que aún sale en amarillo (0..1). Decisión documentada:
    0.5 = la mitad de los conductores no alcanza a frenar. En rojo no sale nadie.
  - `pedestrians_per_min`: peatones/min por cruce peatonal (> 0). Hay un cruce peatonal por brazo en los
    cruces con `crosswalk: true`; los que esperan cruzan todos durante `walk` (no durante `clear`).
- `simulation` (obligatorio): `seed` (entero >= 0), `duration` (s, > 0), `dt` (s, > 0 y <= 1). Valores por
  defecto; un escenario o la CLI los reemplaza.
- Llegadas: Poisson por paso (`rate * dt`), una corriente de números aleatorios por cruce y grupo/cruce
  peatonal (`createRng(seed).fork(...)`), así el resultado no depende del orden de iteración.
- Grupo `i` del cruce (`groupApproaches`) = `i`-ésimo grupo declarado en `plans.<plan>.groups`. Un cruce con más
  grupos que el plan (5+ brazos) no se puede simular con ese plan: error explícito.
- Cebra sin semáforo: siempre `walk`; los peatones cruzan al llegar y no hay cola vehicular (no se bloquea).
- Monitor de invariantes (`src/sim/traffic-invariants.ts`), revisado en cada paso sobre el estado observado,
  sin usar la contabilidad interna del controlador: (a) dos grupos en conflicto nunca en verde/amarillo a la
  vez; (b) entre que un grupo deja verde/amarillo y uno en conflicto entra en verde pasan >= `all_red` s;
  (c) `walk`/`clear` solo con todos los grupos en rojo, y solo salen peatones en `walk`; (d) entre vehículos
  y `walk`, y entre `clear` y el siguiente verde, también >= `all_red` s. El mínimo exigido es el `all_red`
  del spec; un escenario que lo baje produce violaciones (a propósito). Tolerancia de muestreo: un `dt`.

Escenarios con nombre en `scenarios.yaml`:

- `version: 1`, `scenarios.<nombre>`: `description` (texto), `junctions` (`all` o lista de ids de nodo con
  semáforo colocado), `duration` (s, > 0), `seed?`, `dt?`, `overrides?`: `{ all_red?: >= 0,
  demand_multiplier?: > 0, green_scale?: > 0 }`. `demand_multiplier` escala vehículos y peatones;
  `green_scale` multiplica cada `green`. Las fallas inyectadas (`faults`) existen solo para tests y el
  archivo las rechaza.

## Decisiones (versión actual)

- La fase peatonal es exclusiva: todos los grupos vehiculares en rojo.
- Cebra sin semáforo: regla/override con `plan: none` + `crosswalk: true` se coloca como cruce solo peatonal.
  Sin tiempos de fase: el cruce está siempre en `walk` y los vehículos no se bloquean.
- Los `overrides` del yaml quedan vacíos hasta que el director pida alguno concreto.
