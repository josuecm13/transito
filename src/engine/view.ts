import {
  WebGPURenderer,
  Scene,
  Color,
  Fog,
  PerspectiveCamera,
  HemisphereLight,
  DirectionalLight,
} from 'three/webgpu';
import { applyNight, disposeNightResources } from './night-lights.ts';
import { nightFactor } from '../sim/night.ts';
import { DEFAULT_TIME, LIGHTING, stepTransition, type Lighting, type TimeOfDay, type Transition } from '../sim/time-of-day.ts';

export interface View {
  renderer: WebGPURenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  backend: 'WebGPU' | 'WebGL2';
  /** The time of day the lighting is moving to (or at). */
  readonly timeOfDay: TimeOfDay;
  /** Lights, sky and fog follow `time`: blended over 1.5 s, or at once. */
  setTimeOfDay(time: TimeOfDay, options?: { animate?: boolean }): void;
  /** The night factor now shown (0 day .. 1 night, mid-transition in between): what the lamps, lit panes and headlights follow. */
  readonly night: number;
  render(): void;
  dispose(): void;
}

export async function createView(canvas: HTMLCanvasElement): Promise<View> {
  const renderer = new WebGPURenderer({ canvas, antialias: true });
  await renderer.init();
  // Stats cover exactly one view.render() (the renderer's own rAF would otherwise zero them before
  // the debug HUD reads them).
  renderer.info.autoReset = false;
  const backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend
    ? 'WebGPU'
    : 'WebGL2';

  const sky = new Color(0x87ceeb);
  const scene = new Scene();
  scene.background = sky;
  // Soft haze: the whole isthmus has ground now, so distant ridges fade toward the sky instead of cutting
  // off at 350 m. Heavy fog (director's call): fully opaque at 900 m, starting at 60 m. The camera sits ~25 m
  // from the player, so the player and the street around them stay clear.
  const fog = new Fog(sky, 60, 900);
  scene.fog = fog;

  const camera = new PerspectiveCamera(50, 1, 0.5, 5000);

  // Lights start at the original midday look (sim/time-of-day.ts keeps those values); setTimeOfDay moves them.
  const hemisphere = new HemisphereLight(0xffffff, 0x556b2f, 1.2);
  scene.add(hemisphere);
  const sun = new DirectionalLight(0xfff2d6, 2);
  sun.position.set(60, 100, 40);
  scene.add(sun);

  const SUN_DISTANCE = Math.hypot(60, 100, 40);
  const applyLighting = (l: Lighting): void => {
    sun.color.set(l.sunColor);
    sun.intensity = l.sunIntensity;
    sun.position.set(l.sunDirection.x * SUN_DISTANCE, l.sunDirection.y * SUN_DISTANCE, l.sunDirection.z * SUN_DISTANCE);
    hemisphere.color.set(l.skyColor);
    hemisphere.groundColor.set(l.groundColor);
    hemisphere.intensity = l.hemisphereIntensity;
    sky.set(l.horizon);
    fog.color.set(l.horizon); // `new Fog(color)` COPIES the colour: it is not shared with the background
    fog.near = l.fogNear;
    fog.far = l.fogFar;
  };
  let time: TimeOfDay = DEFAULT_TIME;
  let shown: Lighting = LIGHTING[DEFAULT_TIME];
  let transition: Transition | undefined;
  let lastRender = performance.now();
  const setTimeOfDay = (next: TimeOfDay, options?: { animate?: boolean }): void => {
    time = next;
    if (options?.animate === false) {
      transition = undefined;
      shown = LIGHTING[next];
      applyLighting(shown);
    } else {
      transition = { from: shown, to: LIGHTING[next], progress: 0 };
    }
  };

  const resize = (): void => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  };
  window.addEventListener('resize', resize);
  resize();

  return {
    renderer,
    scene,
    camera,
    backend,
    get timeOfDay() {
      return time;
    },
    setTimeOfDay,
    get night() {
      return nightFactor(shown);
    },
    render: () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - lastRender) / 1000);
      lastRender = now;
      if (transition) {
        shown = stepTransition(transition, dt);
        applyLighting(shown);
        if (transition.progress >= 1) transition = undefined;
      }
      applyNight(scene, nightFactor(shown)); // no-op while the factor is unchanged
      renderer.info.reset();
      renderer.render(scene, camera);
    },
    dispose() {
      window.removeEventListener('resize', resize);
      disposeNightResources();
      renderer.dispose();
    },
  };
}
