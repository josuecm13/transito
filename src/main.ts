import { createGame } from './engine/game.ts';
import { worldData } from './plugins/world-data.ts';
import { worldView } from './plugins/world-view.ts';
import { worldPhysics } from './plugins/world-physics.ts';
import { sectorWorlds } from './plugins/sector-worlds.ts';
import { player } from './plugins/player.ts';
import { vehicle } from './plugins/vehicle.ts';
import { landmarkTriggers } from './plugins/landmark-triggers.ts';
import { pedestrians } from './plugins/pedestrians.ts';
import { cameraSettings } from './plugins/camera-settings.ts';
import { cameraFollow } from './plugins/camera-follow.ts';
import { minimap } from './plugins/minimap.ts';
import { screens } from './plugins/screens.ts';
import { pauseMenu } from './plugins/pause-menu.ts';
import { timeOfDay } from './plugins/time-of-day.ts';
import { worldMap } from './plugins/world-map.ts';
import { debugMode } from './plugins/debug-mode.ts';
import { debugHud } from './plugins/debug-hud.ts';
import { trafficSignals } from './plugins/traffic-signals.ts';
import { fogCull } from './plugins/fog-cull.ts';
import { mainMenu } from './plugins/main-menu.ts';
import { loadingScreen } from './ui/loading-screen.ts';

const canvas = document.getElementById('game') as HTMLCanvasElement;
const ui = document.getElementById('ui') as HTMLElement;

const loading = loadingScreen(document.getElementById('loading'));

try {
  await createGame({
    onProgress: loading.progress,
    canvas,
    ui,
    plugins: [
      worldData,
      worldView,
      worldPhysics,
      sectorWorlds,
      player,
      vehicle,
      landmarkTriggers,
      minimap,
      pedestrians,
      cameraFollow,
      cameraSettings,
      timeOfDay,
      screens,
      pauseMenu,
      worldMap,
      debugMode,
      debugHud,
      trafficSignals,
      fogCull,
      mainMenu,
    ],
  });
  loading.done();
} catch (err) {
  loading.done(); // uncover the plugin error box
  throw err;
}
