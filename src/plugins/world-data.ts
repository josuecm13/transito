import raw from '../../specs/map/world.yaml?raw';
import { isthmusUrl } from 'virtual:isthmus';
import type { GamePlugin } from '../ecs/plugin.ts';
import { decodeIsthmus } from '../world/proc/isthmus-codec.ts';
import { buildWorldData } from '../world/world-data.ts';
import { parseSectorFlag } from '../sim/launch-flags.ts';
import { SectorWorldsKey, WorldDataKey, type SectorWorld } from './keys.ts';

export const worldData: GamePlugin = {
  name: 'world-data',
  async setup(ctx) {
    // The isthmus is baked at build time (tools/vite-isthmus.ts): fetched and decoded, not generated here.
    const t0 = performance.now();
    const res = await fetch(isthmusUrl);
    if (!res.ok) throw new Error(`world-data: baked isthmus ${isthmusUrl}: HTTP ${res.status}`);
    const isthmus = decodeIsthmus(new Uint8Array(await res.arrayBuffer()));
    const t1 = performance.now();
    const data = buildWorldData(raw, isthmus);
    const t2 = performance.now();
    ctx.services.provide(WorldDataKey, data);
    // Sectors outside Act 1 (streets, blocks, buildings only), built from the same isthmus; `?sector=none` skips them.
    const sectors: SectorWorld[] = parseSectorFlag(window.location.search).map((id) => {
      const s0 = performance.now();
      const sd = buildWorldData(raw, isthmus, { sector: id });
      console.log(
        `[world-data] sector ${id}: street edges=${sd.streets.graph.edges.length} blocks=${sd.streets.blocks.length} ` +
          `buildings=${sd.buildings.length} generated in ${(performance.now() - s0).toFixed(0)} ms`,
      );
      return { id, data: sd };
    });
    ctx.services.provide(SectorWorldsKey, sectors);
    console.log(
      `[world-data] street edges=${data.streets.graph.edges.length} blocks=${data.streets.blocks.length} ` +
        `buildings=${data.buildings.length} walkGraph nodes=${data.walkGraph.nodes.length} ` +
        `edges=${data.walkGraph.edges.length} isthmus loaded in ${(t1 - t0).toFixed(0)} ms, generated in ${(t2 - t1).toFixed(0)} ms`,
    );
  },
};
