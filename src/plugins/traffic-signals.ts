import { BoxGeometry, CylinderGeometry, Mesh, MeshBasicMaterial, MeshStandardMaterial } from 'three/webgpu';
import signalsYaml from '../../specs/traffic/signals.yaml?raw';
import type { GamePlugin } from '../ecs/plugin.ts';
import { ownSceneAdditions } from '../engine/dispose-object.ts';
import { createSectorHost, type SectorHost } from '../ecs/sector-host.ts';
import { specToScene } from '../world/coords.ts';
import { placeSignals } from '../world/traffic-junctions.ts';
import { parseTrafficSpec } from '../world/traffic-spec.ts';
import { lampLevels, planSignalHeads, type SignalHead } from '../sim/signal-heads.ts';
import { createTrafficSim } from '../sim/traffic-sim.ts';
import type { Signal } from '../sim/signals.ts';
import { DebugModeKey, SectorHostKey, WorldDataKey } from './keys.ts';

const LAMP_ON = { red: 0xff2a1a, yellow: 0xffc21a, green: 0x1aff5a } as const;
const LAMP_OFF = { red: 0x3a0d08, yellow: 0x3a2d08, green: 0x08300f } as const;
const COLORS = ['red', 'yellow', 'green'] as const;
const DOT: Record<Signal, string> = { red: '#ff2a1a', yellow: '#ffc21a', green: '#1aff5a' };
const POLE_H = 4.2;

/**
 * Traffic signals of Act 1 (specs/traffic): runs the headless simulator on the fixed step, draws one head per approach
 * (lamps follow the controller) and, in debug mode, lists every signal's state (L toggles; click a row to fly there).
 * Heads are a scene step of the Act 1 sector host, so the teardown contract holds. Vehicles do not exist yet.
 */
export const trafficSignals: GamePlugin = {
  name: 'traffic-signals',
  dependsOn: ['world-data', 'world-view', 'debug-mode'],
  setup(ctx) {
    const data = ctx.services.get(WorldDataKey);
    const debug = ctx.services.get(DebugModeKey);
    const spec = parseTrafficSpec(signalsYaml);
    const graph = data.streets.graph;
    const placed = placeSignals(graph, spec);
    const sim = createTrafficSim({ graph, spec });
    const heads = planSignalHeads(graph, placed, spec);
    const { terrain } = data;

    // One material per (junction, group, lamp): every head of a group shows the same state.
    const lamps = new Map<string, Record<(typeof COLORS)[number], MeshBasicMaterial>>();
    const lampKey = (h: Pick<SignalHead, 'nodeId' | 'group'>): string => `${h.nodeId}/${h.group}`;
    const paint = (key: string, signal: Signal): void => {
      const m = lamps.get(key);
      if (!m) return;
      const on = lampLevels(signal);
      for (const c of COLORS) m[c].color.setHex(on[c] ? LAMP_ON[c] : LAMP_OFF[c]);
    };
    const paintAll = (): void => {
      for (const j of sim.snapshot().junctions) for (const [g, s] of Object.entries(j.signals)) paint(`${j.nodeId}/${g}`, s);
    };

    const build = (): void => {
      lamps.clear();
      const pole = new CylinderGeometry(0.07, 0.09, POLE_H, 8);
      const box = new BoxGeometry(0.45, 1.25, 0.35);
      const lampGeo = new BoxGeometry(0.28, 0.28, 0.05);
      const metal = new MeshStandardMaterial({ color: 0x2b2f33, roughness: 0.7 });
      for (const h of heads) {
        const key = lampKey(h);
        let m = lamps.get(key);
        if (!m) {
          m = { red: new MeshBasicMaterial(), yellow: new MeshBasicMaterial(), green: new MeshBasicMaterial() };
          lamps.set(key, m);
        }
        const base = specToScene({ x: h.x, y: h.y }, terrain.heightAt(h.x, h.y));
        const post = new Mesh(pole, metal);
        post.position.set(base.x, base.y + POLE_H / 2, base.z);
        const head = new Mesh(box, metal);
        head.position.set(base.x, base.y + POLE_H - 0.7, base.z);
        // The head's +Z (front) points along the arm; spec angle a is scene yaw a about +Y, where +Z maps to (sin a, cos a).
        head.rotation.y = Math.PI / 2 - h.facing;
        ctx.view.scene.add(post, head);
        COLORS.forEach((c, i) => {
          const lamp = new Mesh(lampGeo, m![c]);
          lamp.position.set(0, 0.4 - i * 0.4, 0.19);
          head.add(lamp);
        });
      }
      paintAll();
    };

    let host: SectorHost;
    if (ctx.services.has(SectorHostKey)) host = ctx.services.get(SectorHostKey);
    else {
      host = createSectorHost();
      ctx.services.provide(SectorHostKey, host);
      ctx.own(() => host.unload());
    }
    host.add({ name: 'traffic-signals:heads', build: (own) => ownSceneAdditions(ctx.view.scene, own, build) });

    ctx.addSystem({
      name: 'traffic-signals-step',
      phase: 'fixed',
      run(_c, { dt }) {
        sim.step(dt);
        paintAll();
      },
    });

    // Debug overlay: one row per placed signal.
    const panel = document.createElement('div');
    panel.style.cssText =
      'position:absolute;bottom:8px;left:8px;max-height:45vh;overflow:auto;padding:4px 8px;background:rgba(0,0,0,.65);' +
      'color:#fff;font:12px monospace;display:none';
    ctx.ui.append(panel);
    ctx.own(() => panel.remove());
    const at = new Map(placed.map((p) => [p.junctionNodeId, p]));
    const rows = new Map<number, HTMLDivElement>();
    const title = document.createElement('div');
    title.textContent = `SEMÁFOROS (L)  ${placed.length} cruces`;
    title.style.cssText = 'font-weight:700;margin-bottom:2px';
    panel.append(title);
    for (const p of placed) {
      const row = document.createElement('div');
      row.style.cssText = 'cursor:pointer;white-space:pre;pointer-events:auto';
      row.addEventListener('click', () => debug.teleport({ x: p.x, y: p.y }));
      rows.set(p.junctionNodeId, row);
      panel.append(row);
    }
    const render = (): void => {
      for (const j of sim.snapshot().junctions) {
        const p = at.get(j.nodeId);
        const row = rows.get(j.nodeId);
        if (!p || !row) continue;
        const groups = Object.entries(j.signals).map(([g, s]) => `<span style="color:${DOT[s]}">●</span>${g}`).join(' ');
        const cw = p.crosswalk ? ` peatón ${Object.values(j.crosswalks)[0] ?? '-'}` : '';
        const queue = Object.values(j.queues).reduce((a, b) => a + b, 0);
        row.innerHTML = `#${j.nodeId} ${j.plan ?? 'cebra'} (${p.x.toFixed(0)},${p.y.toFixed(0)}) ${groups}${cw} cola ${queue}`;
      }
    };
    let show = true;
    let lWas = false;
    let sinceRender = 1;
    ctx.addSystem({
      name: 'traffic-signals-overlay',
      phase: 'render',
      run(c, { dt }) {
        const l = c.input.isDown('KeyL');
        if (l && !lWas) show = !show;
        lWas = l;
        const visible = debug.active && show;
        panel.style.display = visible ? 'block' : 'none';
        if (!visible) return;
        sinceRender += dt;
        if (sinceRender < 0.25) return;
        sinceRender = 0;
        render();
      },
    });
  },
};
