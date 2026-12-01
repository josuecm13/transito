import { Box3, Vector3, type Mesh, type Object3D, type Scene } from 'three';
import type { GamePlugin } from '../ecs/plugin.ts';
import { fullyFogged, type Box } from '../sim/fog-cull.ts';

interface Entry {
  object: Object3D;
  box: Box;
}

const entriesOf = (scene: Scene): Entry[] => ((scene.userData.fogCull ??= []) as Entry[]);

/** world-view registers a chunk here; it is hidden while it is fully inside the fog. */
export function registerFogCull(scene: Scene, object: Mesh): void {
  const b = new Box3().setFromObject(object);
  entriesOf(scene).push({ object, box: { min: b.min, max: b.max } });
}

/**
 * Hides registered chunks that are fully fogged, right before drawing. Registered after debug-mode on purpose: its
 * scene.onBeforeRender hook (the debug fog) runs first, so debug view's far fog keeps the whole map drawn.
 */
export const fogCull: GamePlugin = {
  name: 'fog-cull',
  dependsOn: ['world-view', 'debug-mode'],
  setup(ctx) {
    const { scene, camera } = ctx.view;
    const dir = new Vector3();
    const prev = scene.onBeforeRender;
    scene.onBeforeRender = function (this: typeof scene, ...args: Parameters<typeof prev>): void {
      prev.apply(this, args);
      const entries = entriesOf(scene);
      const fog = scene.fog as { far?: number } | null;
      camera.updateMatrixWorld();
      camera.getWorldDirection(dir);
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i]!;
        if (e.object.parent === null) {
          entries.splice(i, 1); // its sector was torn down
          continue;
        }
        e.object.visible = fog?.far === undefined || !fullyFogged(e.box, camera.position, dir, fog.far);
      }
    };
    ctx.own(() => {
      scene.onBeforeRender = prev;
    });
  },
};
