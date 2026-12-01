import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three/webgpu';
import { headOf, personBodyGeometry, personHeadGeometry } from '../engine/person.ts';
import type { GamePlugin } from '../ecs/plugin.ts';
import { CameraControlKey, SectorWorldsKey, WorldDataKey } from './keys.ts';
import { parseSpawnPoint } from '../sim/launch-flags.ts';
import { terrainFor } from '../world/rect-cut.ts';
import { specToScene } from '../world/coords.ts';
import { desiredVelocity, turnTowards, yawFacing } from '../sim/locomotion.ts';
import { TITO_BODY, centerY } from '../sim/body.ts';

/** Game-feel numbers, not world data. Tito's body dimensions live in sim/body.ts. */
const PLAYER = { walk: 4.2, run: 7.5, turnRate: 12 };
const GRAVITY = 9.81;
const MAX_FALL_SPEED = 30;
/** Dropped onto the ground from this height (m) at spawn, so the capsule never starts inside the heightfield. */
const SPAWN_LIFT = 0.1;
/** Stays glued to the ground going downhill up to this step (m), instead of free-falling off every slope change. */
const SNAP_TO_GROUND = 0.3;
/** Distance from the feet to the capsule center. */
const CENTER_Y = centerY(TITO_BODY);

export const player: GamePlugin = {
  name: 'player',
  dependsOn: ['world-data', 'world-physics', 'camera-settings'],
  setup(ctx) {
    const act1 = ctx.services.get(WorldDataKey);
    const { slice } = act1;
    const camera = ctx.services.get(CameraControlKey);
    const { rapier: R, world } = ctx.physics;

    let start = slice.spawn.position;
    const wanted = new URLSearchParams(window.location.search).get('spawn');
    if (wanted) {
      // `?spawn=x,y`: a spec point anywhere on the map (dev affordance, e.g. to walk a sector next to Act 1); else a landmark id.
      const at = parseSpawnPoint(wanted);
      const l = slice.landmarks.find((m) => m.id === wanted);
      if (at) start = at;
      else if (l) start = l.position;
      else console.warn(`[player] ?spawn="${wanted}" is neither x,y nor a landmark in the active slice; using default spawn`);
    }
    // Stand on the ground model of whichever world holds the start (Act 1's fine grid, a sector's, else the far grid).
    const terrain = terrainFor(act1, ctx.services.has(SectorWorldsKey) ? ctx.services.get(SectorWorldsKey) : [], start);
    const p0 = specToScene(start, terrain.heightAt(start.x, start.y));

    const body = world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(p0.x, p0.y + CENTER_Y + SPAWN_LIFT, p0.z),
    );
    const collider = world.createCollider(R.ColliderDesc.capsule(TITO_BODY.halfHeight, TITO_BODY.radius), body);

    const controller = world.createCharacterController(0.05);
    controller.setSlideEnabled(true);
    controller.enableAutostep(0.2, 0.1, false);
    controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((55 * Math.PI) / 180);
    controller.enableSnapToGround(SNAP_TO_GROUND);

    const mesh = new Group();
    const mat = new MeshStandardMaterial({ color: 0x14b8c4 });
    const body3d = new Mesh(personBodyGeometry(TITO_BODY), mat);
    const head3d = new Mesh(personHeadGeometry(TITO_BODY), new MeshStandardMaterial({ color: 0xe0b48c }));
    body3d.position.y = CENTER_Y;
    head3d.position.y = CENTER_Y;
    const head = headOf(TITO_BODY);
    // The white nose marks which way he faces; it sits on the face of the head.
    const nose = new Mesh(new BoxGeometry(0.12, 0.12, 0.16), new MeshStandardMaterial({ color: 0xffffff }));
    nose.position.set(0, head.centerY, -head.radius - 0.03);
    mesh.add(body3d, head3d, nose);
    mesh.position.set(p0.x, p0.y, p0.z);
    ctx.view.scene.add(mesh);

    const entity = ctx.ecs.add({
      position: { x: p0.x, y: p0.y, z: p0.z },
      yaw: 0,
      player: true,
      populationFocus: true,
      cameraTarget: true,
      obstacle: { radius: TITO_BODY.radius },
      body: { handle: body.handle },
      view: { object: mesh },
    });

    let vy = 0;
    let grounded = false;
    let moveDir: { x: number; z: number } | null = null;

    ctx.addSystem({
      name: 'player-move',
      phase: 'fixed',
      run(c, { dt }) {
        if (camera.free) {
          moveDir = null; // debug free camera: Tito stays where he is
          return;
        }
        if (entity.inVehicle) {
          moveDir = null; // the vehicle plugin owns the body while Tito is inside a car
          return;
        }
        const running = c.input.isDown('ShiftLeft') || c.input.isDown('ShiftRight');
        const v = desiredVelocity(c.input.moveAxis(), running, PLAYER, camera.chase ? camera.yaw : 0);
        moveDir = v.x !== 0 || v.z !== 0 ? { x: v.x, z: v.z } : null;
        // No gravity while grounded: a downward component on the huge ground cuboid at 5 km
        // coordinates makes Rapier's character controller cancel the horizontal move (f32 precision).
        vy = grounded ? 0 : Math.max(vy - GRAVITY * dt, -MAX_FALL_SPEED);
        controller.computeColliderMovement(collider, { x: v.x * dt, y: vy * dt, z: v.z * dt });
        grounded = controller.computedGrounded();
        const m = controller.computedMovement();
        const t = body.translation();
        body.setNextKinematicTranslation({ x: t.x + m.x, y: t.y + m.y, z: t.z + m.z });
      },
    });

    ctx.addSystem({
      name: 'player-sync',
      phase: 'update',
      run(_c, { dt }) {
        const t = body.translation();
        entity.position.x = t.x;
        entity.position.y = t.y - CENTER_Y;
        entity.position.z = t.z;
        if (moveDir) {
          entity.yaw = turnTowards(entity.yaw ?? 0, yawFacing(moveDir.x, moveDir.z), PLAYER.turnRate, dt);
        }
        mesh.position.set(entity.position.x, entity.position.y, entity.position.z);
        mesh.rotation.y = entity.yaw ?? 0;
      },
    });
  },
};
