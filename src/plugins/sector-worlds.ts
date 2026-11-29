import type { GamePlugin } from '../ecs/plugin.ts';
import { ownSceneAdditions } from '../engine/dispose-object.ts';
import { createSectorHost } from '../ecs/sector-host.ts';
import { releaseSharedLayer } from '../ui/minimap-layer.ts';
import { openRects, sectorCutsFor } from '../world/rect-cut.ts';
import { SectorWorldsKey, WorldDataKey } from './keys.ts';
import { buildScene } from './world-view.ts';
import { buildBody } from './world-physics.ts';

/**
 * Sectors built outside Act 1 (world-data builds them; `?sector=none` builds none), loaded next to it so the director can see
 * and walk them: streets, blocks, buildings and ground only. Each gets its own SectorHost with a scene step and a physics step,
 * the same build functions as Act 1 given that sector's WorldData and its cut: Act 1 and every sector loaded before it
 * (nothing is drawn or collided twice, where baked grids or rects overlap the first to load owns the overlap).
 */
export const sectorWorlds: GamePlugin = {
  name: 'sector-worlds',
  dependsOn: ['world-data', 'world-view', 'world-physics'],
  setup(ctx) {
    if (!ctx.services.has(SectorWorldsKey)) return;
    const act1 = ctx.services.get(WorldDataKey);
    const sectors = ctx.services.get(SectorWorldsKey);
    const cuts = sectorCutsFor(act1, sectors); // each sector is cut against Act 1 and the sectors loaded before it
    for (const [i, w] of sectors.entries()) {
      const cut = cuts[i] as (typeof cuts)[number];
      const host = createSectorHost();
      ctx.own(() => host.unload()); // game.stop(): free the sector with the plugin
      host.add({ name: `sector:${w.id}:scene`, build: (own) => ownSceneAdditions(ctx.view.scene, own, () => { buildScene(ctx, w.data, { id: w.id, cut }); }) });
      host.add({ name: `sector:${w.id}:body`, build: (own) => { buildBody(ctx, own, w.data, { cut, open: openRects(act1, sectors, i) }); } });
      // The M0 map layer is rebuilt lazily by the world map after a reload.
      host.add({ name: `sector:${w.id}:m0-layer`, build: (own) => { own(() => releaseSharedLayer(w.data)); } });
    }
  },
};
