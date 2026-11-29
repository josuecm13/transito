import { Vector3 } from 'three/webgpu';
import type { GamePlugin } from '../ecs/plugin.ts';
import { CameraControlKey, DebugModeKey, LandCoverKey, ScreensKey, SectorHostKey, WorldDataKey, type DebugInfo, type DebugMode } from './keys.ts';
import { SENSITIVITY_STEPS } from '../sim/camera-settings.ts';
import {
  FLY,
  anglesOf,
  clampPose,
  flyStep,
  lookStep,
  overviewPose,
  parseDebugFlag,
  teleportPose,
  viewDirection,
  wheelSpeed,
  type FlyPose,
} from '../sim/debug-fly.ts';
import { debugFogFrame, enterDebugFog, leaveDebugFog, toggleDebugFog, type DebugFog, type FogRange } from '../sim/debug-fog.ts';
import { coverAt } from '../world/cover.ts';
import { sceneToSpec } from '../world/coords.ts';
import { formatReloadLine } from '../ecs/sector-host.ts';
import type { Vec2 } from '../world/vec.ts';

/**
 * Debug view tuning (dev tool, not world data): see the whole isthmus from the overview pose.
 * fogNear/fogFar apply only while the debug fog toggle (F) is off; by default the time-of-day fog stays.
 */
const DEBUG_VIEW = { near: 2, far: 40000, fogNear: 30000, fogFar: 60000 };
const FAR_FOG: FogRange = { near: DEBUG_VIEW.fogNear, far: DEBUG_VIEW.fogFar };

/** Debug mode: free-fly camera over the whole map, Tito and the car frozen. Off by default. */
export const debugMode: GamePlugin = {
  name: 'debug-mode',
  dependsOn: ['screens', 'camera-settings', 'world-data', 'world-view'],
  setup(ctx) {
    const screens = ctx.services.get(ScreensKey);
    const control = ctx.services.get(CameraControlKey);
    const { spec, terrain } = ctx.services.get(WorldDataKey);
    const cover = ctx.services.get(LandCoverKey);
    const bounds = { minX: 0, minY: 0, maxX: spec.bounds.width, maxY: spec.bounds.height };
    const groundAt = (x: number, y: number): number => terrain.heightAt(x, y);
    const camera = ctx.view.camera;
    const scene = ctx.view.scene;

    const badge = document.createElement('div');
    badge.textContent = 'DEBUG';
    badge.style.cssText =
      'position:absolute;top:8px;right:8px;padding:2px 10px;background:#c0392b;color:#fff;' +
      'font:700 14px monospace;letter-spacing:2px;border-radius:3px;pointer-events:none;display:none';
    ctx.ui.append(badge);

    let active = false;
    let info: DebugInfo | undefined;
    let pose: FlyPose | undefined;
    let saved: FlyPose | undefined;
    let speed: number = FLY.defaultSpeed;
    let notches = 0;
    const saveView = { near: camera.near, far: camera.far };
    let fogState: DebugFog | undefined;
    const fogOf = (): { near: number; far: number } | undefined => {
      const f = scene.fog as { near?: number; far?: number } | null;
      return f && typeof f.near === 'number' && typeof f.far === 'number' ? (f as { near: number; far: number }) : undefined;
    };

    const enter = (): void => {
      active = true;
      control.free = true;
      pose = undefined; // read from the camera on the next render step
      saved = undefined;
      notches = 0;
      saveView.near = camera.near;
      saveView.far = camera.far;
      camera.near = DEBUG_VIEW.near;
      camera.far = DEBUG_VIEW.far;
      camera.updateProjectionMatrix();
      const fog = fogOf();
      fogState = fog ? enterDebugFog(fog) : undefined;
      badge.style.display = 'block';
    };
    const leave = (): void => {
      active = false;
      control.free = false; // camera-settings releases the pointer lock when the mode needs none
      info = undefined;
      pose = undefined;
      saved = undefined;
      camera.near = saveView.near;
      camera.far = saveView.far;
      camera.updateProjectionMatrix();
      const fog = fogOf();
      if (fog && fogState) {
        const r = leaveDebugFog(fogState, fog);
        fog.near = r.near;
        fog.far = r.far;
      }
      fogState = undefined;
      badge.style.display = 'none';
    };

    const service: DebugMode = {
      get active() {
        return active;
      },
      get info() {
        return info;
      },
      toggle() {
        if (active) leave();
        else enter();
      },
      teleport(at: Vec2) {
        if (!active) return;
        saved = undefined;
        pose = clampPose(teleportPose(at, groundAt(at.x, at.y)), bounds, groundAt);
      },
    };
    ctx.services.provide(DebugModeKey, service);

    // The debug fog is applied right before drawing: the time of day writes the scene fog inside
    // view.render() (on a change), after every system has run, and must not undo the toggle.
    const prevBeforeRender = scene.onBeforeRender;
    scene.onBeforeRender = function (this: typeof scene, ...args: Parameters<typeof prevBeforeRender>): void {
      prevBeforeRender.apply(this, args);
      const fog = fogOf();
      if (!active || !fog || !fogState) return;
      const next = debugFogFrame(fogState, fog, FAR_FOG);
      fogState = next.state;
      fog.near = next.apply.near;
      fog.far = next.apply.far;
    };
    ctx.own(() => {
      scene.onBeforeRender = prevBeforeRender;
    });

    const onWheel = (e: WheelEvent): void => {
      if (active && screens.top === undefined) notches -= Math.max(-3, Math.min(3, e.deltaY / 100));
    };
    window.addEventListener('wheel', onWheel, { passive: true });
    ctx.own(() => window.removeEventListener('wheel', onWheel));

    // F4 (debug only): free and rebuild the Act 1 sector, then log what stayed resident (doc 12, card 8).
    const sector = ctx.services.get(SectorHostKey);
    const reloadSector = (): void => {
      sector.reload();
      const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
      const info = (ctx.view.renderer as { info?: { memory?: { geometries?: number } } } | undefined)?.info;
      console.log(
        formatReloadLine(sector.generation - 1, {
          children: scene.children.length,
          geometries: info?.memory?.geometries,
          colliders: ctx.physics.world.colliders?.len?.(),
          heapMb: mem ? Math.round(mem.usedJSHeapSize / 1048576) : undefined,
        }),
      );
    };
    let f4Was = false;
    let f2Was = false;
    let oWas = false;
    let fWas = false;
    ctx.addSystem({
      name: 'debug-mode-input',
      phase: 'input',
      run(c) {
        const f2 = c.input.isDown('F2');
        if (f2 && !f2Was) service.toggle();
        f2Was = f2;
        const f4 = c.input.isDown('F4');
        if (f4 && !f4Was && active) reloadSector();
        f4Was = f4;
        const o = c.input.isDown('KeyO');
        if (o && !oWas && active && pose) {
          if (saved) {
            pose = saved;
            saved = undefined;
          } else {
            saved = pose;
            pose = overviewPose(bounds, camera.fov, camera.aspect);
          }
        }
        oWas = o;
        const f = c.input.isDown('KeyF');
        if (f && !fWas && active && fogState) fogState = toggleDebugFog(fogState);
        fWas = f;
      },
    });

    const dir = new Vector3();
    ctx.addSystem({
      name: 'debug-mode-camera',
      phase: 'render',
      run(c, { dt }) {
        if (!active) return;
        if (!pose) {
          camera.getWorldDirection(dir);
          pose = { x: camera.position.x, y: camera.position.y, z: camera.position.z, ...anglesOf(dir) };
        }
        if (!c.pause.paused) {
          const m = c.input.takeMouseDelta();
          if (m.x !== 0 || m.y !== 0) {
            pose = lookStep(pose, m.x, m.y, SENSITIVITY_STEPS[control.settings.sensitivity] ?? 0.003, control.settings.invertY);
          }
          if (notches !== 0) {
            speed = wheelSpeed(speed, notches);
            notches = 0;
          }
          const i = c.input;
          const axis = i.moveAxis();
          pose = flyStep(
            pose,
            { forward: axis.y, right: axis.x, up: (i.isDown('Space') ? 1 : 0) - (i.isDown('KeyC') ? 1 : 0) },
            speed,
            i.isDown('ShiftLeft') || i.isDown('ShiftRight'),
            dt,
            bounds,
            groundAt,
          );
        }
        const d = viewDirection(pose);
        camera.position.set(pose.x, pose.y, pose.z);
        camera.lookAt(pose.x + d.x, pose.y + d.y, pose.z + d.z);
        const at = sceneToSpec(pose);
        info = { x: at.x, y: at.y, height: pose.y, ground: groundAt(at.x, at.y), cover: coverAt(cover, at.x, at.y), speed };
      },
    });

    if (parseDebugFlag(window.location.search)) enter();
  },
};
