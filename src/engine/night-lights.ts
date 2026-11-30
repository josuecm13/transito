/**
 * Night: street lamps, lamp glow, car headlamps / headlight and the lit panes of the facade, all driven by ONE factor
 * (sim/night.ts `nightFactor`, from the blended `Lighting.night`). `applyNight(scene, n)` is called by the view when the factor
 * changes; objects built later start from `currentNight()`.
 *
 * Night-only objects carry `userData.night` (see NightKind) and are `visible = false` at factor 0: nothing is drawn.
 * Budget: no real light per lamp; the lamps are two InstancedMeshes (heads + glow discs) per built sector, the only real
 * light is the player car's SpotLight (plugins/vehicle.ts).
 *
 * Ownership: the lamp materials are shared (`userData.shared`), so sector teardown (disposeObject) leaves them alone; the
 * lamp geometries belong to their meshes. `disposeNightResources()` (game stop) releases the materials.
 */
import {
  CircleGeometry, Color, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Material, Matrix4, Mesh, MeshBasicMaterial,
  MeshStandardMaterial, AdditiveBlending, Object3D, PlaneGeometry, Quaternion, Scene, SpotLight, Vector3, type BufferGeometry,
} from 'three/webgpu';
import { glintOpacity, glowOpacity, headlampEmissive, headlightIntensity, lampHeadScale, nightVisible, windowEmissiveIntensity } from '../sim/night.ts';
import { currentNight, setCurrentNight } from './night-level.ts';
import { surfaces } from './surfaces.ts';

export type NightKind = 'lamps' | 'headlamp' | 'headlight';

/** Lamp head height above the sidewalk and glow disc radius / lift (m). */
export const LAMP_HEIGHT = 6.5;
export const GLOW_RADIUS = 7;
const GLOW_LIFT = 0.35;
const HEAD_COLOR = 0xffd9a0;

interface LampMaterials { head: MeshBasicMaterial; glow: MeshBasicMaterial; glint: MeshBasicMaterial }
let shared: LampMaterials | undefined;

function lampMaterials(): LampMaterials {
  if (shared) return shared;
  const head = new MeshBasicMaterial({ color: HEAD_COLOR, fog: false });
  head.name = 'night:lamp-head';
  const glow = new MeshBasicMaterial({ color: 0xffffff, vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, opacity: 0 });
  glow.name = 'night:lamp-glow';
  // Tower glints: no fog (they are meant to pierce it), additive and dim, pulled toward the camera so they never z-fight the wall.
  const glint = new MeshBasicMaterial({ color: 0xffffff, fog: false, transparent: true, blending: AdditiveBlending, depthWrite: false, opacity: 0 });
  glint.polygonOffset = true;
  glint.polygonOffsetFactor = -4;
  glint.polygonOffsetUnits = -4;
  glint.name = 'night:glint';
  head.userData.shared = true;
  glow.userData.shared = true;
  glint.userData.shared = true;
  shared = { head, glow, glint };
  setSharedLevel(shared, currentNight());
  return shared;
}

function setSharedLevel(m: LampMaterials, n: number): void {
  m.head.color.set(HEAD_COLOR).multiplyScalar(lampHeadScale(n));
  m.glow.opacity = glowOpacity(n);
  m.glint.opacity = glintOpacity(n);
}

/** Marks `obj` as night-only of `kind` and puts it in the state the scene shows now. */
export function tagNight<T extends Object3D>(obj: T, kind: NightKind): T {
  obj.userData.night = kind;
  applyTo(obj, currentNight());
  return obj;
}

function applyTo(o: Object3D, n: number): void {
  const kind = o.userData.night as NightKind | undefined;
  if (kind === 'lamps') o.visible = nightVisible(n);
  else if (kind === 'headlight') {
    o.visible = nightVisible(n);
    (o as SpotLight).intensity = headlightIntensity(n);
  } else if (kind === 'headlamp') {
    const m = (o as Mesh).material as MeshStandardMaterial;
    m.emissiveIntensity = headlampEmissive(n);
  }
}

let applied = -1;

/** Applies the night factor `n` to everything tagged in `scene`, the shared lamp materials and the facade. A no-op while `n` is unchanged. */
export function applyNight(scene: Scene, n: number): void {
  if (n === applied) return;
  applied = n;
  setCurrentNight(n);
  const set = surfaces();
  if (set) set.materials.facade.emissiveIntensity = windowEmissiveIntensity(n);
  if (shared) setSharedLevel(shared, n);
  scene.traverse((o) => { if (o.userData.night !== undefined) applyTo(o, n); });
}

/** Releases the shared lamp materials (game stop). Safe to call twice; lamps built afterwards re-create them. */
export function disposeNightResources(): void {
  if (shared) {
    shared.head.dispose();
    shared.glow.dispose();
    shared.glint.dispose();
    shared = undefined;
  }
  applied = -1;
  setCurrentNight(0);
}

/** A flat disc, bright in the middle and black at the rim (black adds nothing under additive blending). */
function glowGeometry(): BufferGeometry {
  const g = new CircleGeometry(GLOW_RADIUS, 14);
  g.rotateX(-Math.PI / 2);
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3); // all black except vertex 0 (the centre of the fan)
  col.set([1, 0.78, 0.42], 0);
  g.setAttribute('color', new Float32BufferAttribute(col, 3));
  return g;
}

/**
 * Street lamps at `points` (scene space, y = ground): one InstancedMesh of heads at LAMP_HEIGHT and one of additive glow
 * discs on the ground, in a Group tagged 'lamps' (hidden by day). No real lights.
 */
export function lampsGroup(points: readonly { x: number; y: number; z: number }[], name = 'street-lamps'): Group {
  const mats = lampMaterials();
  const group = new Group();
  group.name = name;
  if (points.length > 0) {
    const heads = new InstancedMesh(new IcosahedronGeometry(0.4, 0), mats.head, points.length);
    const glows = new InstancedMesh(glowGeometry(), mats.glow, points.length);
    heads.name = `${name}:heads`;
    glows.name = `${name}:glow`;
    glows.renderOrder = 1;
    const m = new Matrix4();
    points.forEach((p, i) => {
      heads.setMatrixAt(i, m.makeTranslation(p.x, p.y + LAMP_HEIGHT, p.z));
      glows.setMatrixAt(i, m.makeTranslation(p.x, p.y + GLOW_LIFT, p.z));
    });
    heads.instanceMatrix.needsUpdate = true;
    glows.instanceMatrix.needsUpdate = true;
    group.add(heads, glows);
  }
  return tagNight(group, 'lamps');
}

const GLINT_WARM = new Color(0xffc25a);
const GLINT_COOL = new Color(0xbcd8ff);

/**
 * Skyline glints at `points` (scene space: position of the window centre, `yaw` turns the quad's +Z to the wall's outward normal):
 * ONE InstancedMesh of small quads in a Group tagged 'lamps' (hidden by day). Not fogged and dim: see sim/skyline-glints.ts.
 */
export function glintsGroup(points: readonly { x: number; y: number; z: number; yaw: number; brightness: number; cool: boolean }[], size: { width: number; height: number }, name = 'skyline-glints'): Group {
  const group = new Group();
  group.name = name;
  if (points.length > 0) {
    const mesh = new InstancedMesh(new PlaneGeometry(size.width, size.height), lampMaterials().glint, points.length);
    mesh.name = `${name}:quads`;
    mesh.renderOrder = 1;
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const c = new Color();
    points.forEach((p, i) => {
      m.compose(new Vector3(p.x, p.y, p.z), q.setFromAxisAngle(up, p.yaw), new Vector3(1, 1, 1));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.copy(p.cool ? GLINT_COOL : GLINT_WARM).multiplyScalar(p.brightness));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    group.add(mesh);
  }
  return tagNight(group, 'lamps');
}

/** True for materials that disposeObject must leave alone (a convenience for tests). */
export const isSharedMaterial = (m: Material): boolean => m.userData.shared === true;
