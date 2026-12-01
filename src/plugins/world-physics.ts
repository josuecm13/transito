import type { GameContext, GamePlugin } from '../ecs/plugin.ts';
import { SectorHostKey, SectorWorldsKey, WorldDataKey } from './keys.ts';
import { createSectorHost, type SectorHost } from '../ecs/sector-host.ts';
import type { Scope } from '../ecs/scope.ts';
import { specAngleToSceneYaw, specToScene } from '../world/coords.ts';
import { GROUND_GROUPS } from '../engine/physics.ts';
import type { WorldData } from '../world/world-data.ts';
import type { Rect } from '../world/geometry.ts';
import { drawnGroundOf } from '../world/drawn-ground.ts';
import { insideAny, openRects, type SectorCut } from '../world/rect-cut.ts';

const WALL_THICKNESS = 0.5;
const WALL_HEIGHT = 3;
/** Walls are cut into pieces of at most this length (m) and sunk this far (m) below the lowest ground under each piece. */
const WALL_PIECE = 20;
const WALL_SINK = 2;

const yawQuat = (yaw: number) => ({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) });

export const worldPhysics: GamePlugin = {
  name: 'world-physics',
  dependsOn: ['world-data', 'world-view'],
  setup(ctx) {
    // Act 1 is sector #1: join the host world-view provides (a standalone host when it is absent, e.g. in tests).
    let host: SectorHost;
    if (ctx.services.has(SectorHostKey)) host = ctx.services.get(SectorHostKey);
    else {
      host = createSectorHost();
      ctx.services.provide(SectorHostKey, host);
      ctx.own(() => host.unload());
    }
    host.add({
      name: 'world-physics:body',
      build: (own) => {
        // Act 1's boundary walls inside a loaded sector's rect are left to that sector: the player walks out of Act 1 into it.
        const sectors = ctx.services.has(SectorWorldsKey) ? ctx.services.get(SectorWorldsKey) : [];
        buildBody(ctx, own, undefined, { open: openRects(ctx.services.get(WorldDataKey), sectors, -1) });
      },
    });
  },
};

/**
 * One fixed body with the ground heightfield, building cuboids and wall boxes of `data` (default: Act 1). With `sector`
 * (a second WorldData next to Act 1) the heightfield skips Act 1's baked rect, buildings and wall pieces inside Act 1's
 * rects are left to Act 1: the two bodies never stack colliders over the same ground. Returns the collider count.
 *
 * Boundary walls (rect edges, coast) are dropped where they lie inside another loaded world's slice rect (`open`, default for a
 * sector: the rects of its owners, `cut.routes`): that world builds its own bounds, so the walls that stay are the outer boundary
 * of the union and nothing blocks the walk from one world into the next.
 */
export function buildBody(ctx: GameContext, own: Scope['own'], data: WorldData = ctx.services.get(WorldDataKey), sector?: { cut?: SectorCut; open?: readonly Rect[] }): number {
  const { slice, terrain } = data;
  const cut = sector?.cut;
  const open = sector?.open ?? cut?.routes ?? [];
  const all = [...data.buildings, ...data.landmarkBuildings];
  const buildings = cut ? all.filter((b) => !insideAny(cut.content, b.center)) : all;
  const { rapier: R, world } = ctx.physics;
  const body = world.createRigidBody(R.RigidBodyDesc.fixed());
  // Removing the fixed body also removes every collider attached to it.
  own(() => world.removeRigidBody(body));
  let count = 0;

  // Ground: a heightfield over the baked terrain (active rect + skirt).
  const fields = cut ? terrain.heightfieldPieces(cut.ground) : [terrain.heightfield()];
  const drawn = drawnGroundOf(data);
  for (const hf of fields) {
    // Lift each node to the ground as drawn (road layers rest on the land mesh, up to a metre above the ideal terrain).
    if (drawn) {
      const rows = hf.nrows + 1;
      const dx = hf.scale.x / hf.ncols;
      const dz = hf.scale.z / hf.nrows;
      for (let c = 0; c <= hf.ncols; c++) {
        for (let r = 0; r <= hf.nrows; r++) hf.heights[r + c * rows] = drawn(hf.center.x - hf.scale.x / 2 + c * dx, -(hf.center.z - hf.scale.z / 2 + r * dz));
      }
    }
    world.createCollider(
      R.ColliderDesc.heightfield(hf.nrows, hf.ncols, hf.heights, hf.scale)
        .setTranslation(hf.center.x, 0, hf.center.z)
        .setCollisionGroups(GROUND_GROUPS),
      body,
    );
    count++;
  }
  const hf = fields[0] ?? { ncols: 0, nrows: 0 };

  for (const b of buildings) {
    const c = specToScene(b.center, terrain.footprintBase(b) + b.height / 2);
    world.createCollider(
      R.ColliderDesc.cuboid(b.width / 2, b.height / 2, b.depth / 2)
        .setTranslation(c.x, c.y, c.z)
        .setRotation(yawQuat(specAngleToSceneYaw(b.angle))),
      body,
    );
    count++;
  }

  for (const [a, b] of slice.walls) {
    const total = Math.hypot(b.x - a.x, b.y - a.y);
    if (total < 1e-6) continue;
    const yaw = specAngleToSceneYaw(Math.atan2(b.y - a.y, b.x - a.x));
    // Cut into short pieces so each box can follow the terrain: from below the lowest ground
    // under the piece to WALL_HEIGHT above the highest.
    const pieces = Math.max(1, Math.ceil(total / WALL_PIECE));
    for (let k = 0; k < pieces; k++) {
      const p0 = { x: a.x + ((b.x - a.x) * k) / pieces, y: a.y + ((b.y - a.y) * k) / pieces };
      const p1 = { x: a.x + ((b.x - a.x) * (k + 1)) / pieces, y: a.y + ((b.y - a.y) * (k + 1)) / pieces };
      const pm = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
      if (insideAny(open, pm)) continue; // inside another world's rect: it builds its own bounds there (and no wall across the seam)
      const hs = [terrain.heightAt(p0.x, p0.y), terrain.heightAt(pm.x, pm.y), terrain.heightAt(p1.x, p1.y)];
      const bottom = Math.min(...hs) - WALL_SINK;
      const top = Math.max(...hs) + WALL_HEIGHT;
      const mid = specToScene(pm, (bottom + top) / 2);
      world.createCollider(
        R.ColliderDesc.cuboid(total / pieces / 2, (top - bottom) / 2, WALL_THICKNESS / 2)
          .setTranslation(mid.x, mid.y, mid.z)
          .setRotation(yawQuat(yaw)),
        body,
      );
      count++;
    }
  }

  console.log(`[world-physics] colliders=${count} (buildings=${buildings.length}, wall segments=${slice.walls.length}, heightfield=${fields.length} piece(s), first ${hf.ncols}x${hf.nrows} cells of ${terrain.grid.cell} m)`);
  return count;
}
