/**
 * Time of day: lighting table, blending, persistence and parsing. Pure (no three.js, no DOM): the view applies the result.
 * Ported from the sibling geospatial-reconstruction-engine (scene/themes/timeOfDay.ts); midday keeps TRÁNSITO's original look.
 */

export const TIMES_OF_DAY = ['dawn', 'midday', 'golden-hour', 'night'] as const;
export type TimeOfDay = (typeof TIMES_OF_DAY)[number];
export const DEFAULT_TIME: TimeOfDay = 'midday';

/** Spanish labels for the UI. */
export const TIME_LABEL: Readonly<Record<TimeOfDay, string>> = {
  dawn: 'Amanecer',
  midday: 'Mediodía',
  'golden-hour': 'Hora dorada',
  night: 'Noche',
};

/** One versioned localStorage key holding the bare time id. */
export const TIME_KEY = 'transito.timeOfDay';

/** How long a change of time takes to play, seconds. */
export const TRANSITION_SECONDS = 1.5;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Lighting {
  /** Unit vector toward the sun (x east, y up, z south, as in three.js world space). */
  sunDirection: Vec3;
  sunColor: string;
  sunIntensity: number;
  /** Hemisphere light: sky colour from above, ground colour from below. */
  skyColor: string;
  groundColor: string;
  hemisphereIntensity: number;
  /** Colour of the background and the fog (the horizon). */
  horizon: string;
  /** Fog start and end distance, metres (fogNear < fogFar). */
  fogNear: number;
  fogFar: number;
  /** 0 by day, 1 at night. */
  night: number;
}

/** Unit vector toward a point `elevation` degrees above the horizon, `heading` degrees from east toward south. */
function toward(elevation: number, heading: number): Vec3 {
  const [e, h] = [(elevation * Math.PI) / 180, (heading * Math.PI) / 180];
  return { x: Math.cos(e) * Math.cos(h), y: Math.sin(e), z: Math.cos(e) * Math.sin(h) };
}

function unit(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  return { x: x / l, y: y / l, z: z / l };
}

/**
 * The geospatial table was tuned for lights of 0.9 hemisphere / 2.2 sun; TRÁNSITO's midday is 1.2 / 2 (its materials were
 * tuned against that). The other times are scaled by the same ratios so the contrast between times is kept.
 */
const HEMI_SCALE = 1.2 / 0.9;
const SUN_SCALE = 2 / 2.2;

export const LIGHTING: Readonly<Record<TimeOfDay, Lighting>> = {
  dawn: { sunDirection: toward(8, 0), sunColor: '#ff9f7a', sunIntensity: 1.5 * SUN_SCALE, skyColor: '#f2b5a0', groundColor: '#4a3a44', hemisphereIntensity: 0.75 * HEMI_SCALE, horizon: '#e8c0a8', fogNear: 25, fogFar: 600, night: 0 },
  // The game's original fixed look.
  midday: { sunDirection: unit(60, 100, 40), sunColor: '#fff2d6', sunIntensity: 2, skyColor: '#ffffff', groundColor: '#556b2f', hemisphereIntensity: 1.2, horizon: '#87ceeb', fogNear: 60, fogFar: 900, night: 0 },
  'golden-hour': { sunDirection: toward(12, 180), sunColor: '#ff9a3c', sunIntensity: 1.9 * SUN_SCALE, skyColor: '#f5b87a', groundColor: '#3e2f2a', hemisphereIntensity: 0.6 * HEMI_SCALE, horizon: '#e6b078', fogNear: 50, fogFar: 1100, night: 0 },
  night: { sunDirection: toward(35, 300), sunColor: '#8fa8d8', sunIntensity: 0.6 * SUN_SCALE, skyColor: '#4a6096', groundColor: '#10131c', hemisphereIntensity: 1.4 * HEMI_SCALE, horizon: '#080b14', fogNear: 40, fogFar: 700, night: 1 },
};

/** `t` of the way from hex colour `a` to `b` ("#rrggbb"), blended per sRGB channel. */
export function lerpHex(a: string, b: string, t: number): string {
  const [x, y] = [parseInt(a.slice(1), 16), parseInt(b.slice(1), 16)];
  const channel = (shift: number): number => Math.round(((x >> shift) & 255) * (1 - t) + ((y >> shift) & 255) * t);
  return `#${((channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).padStart(6, '0')}`;
}

/** Unit direction `t` of the way from `a` to `b` along the arc (a straight blend when nearly equal or opposite). */
export function slerp(a: Vec3, b: Vec3, t: number): Vec3 {
  const dot = Math.min(1, Math.max(-1, a.x * b.x + a.y * b.y + a.z * b.z));
  const angle = Math.acos(dot);
  const sin = Math.sin(angle);
  const [wa, wb] = sin < 1e-6 ? [1 - t, t] : [Math.sin((1 - t) * angle) / sin, Math.sin(t * angle) / sin];
  const v = { x: a.x * wa + b.x * wb, y: a.y * wa + b.y * wb, z: a.z * wa + b.z * wb };
  const length = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

export function blendLighting(a: Lighting, b: Lighting, t: number): Lighting {
  return {
    sunDirection: slerp(a.sunDirection, b.sunDirection, t),
    sunColor: lerpHex(a.sunColor, b.sunColor, t),
    sunIntensity: mix(a.sunIntensity, b.sunIntensity, t),
    skyColor: lerpHex(a.skyColor, b.skyColor, t),
    groundColor: lerpHex(a.groundColor, b.groundColor, t),
    hemisphereIntensity: mix(a.hemisphereIntensity, b.hemisphereIntensity, t),
    horizon: lerpHex(a.horizon, b.horizon, t),
    fogNear: mix(a.fogNear, b.fogNear, t),
    fogFar: mix(a.fogFar, b.fogFar, t),
    night: mix(a.night, b.night, t),
  };
}

export const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/** A time id from untrusted input (URL value, stored string); undefined for anything else. Case and spacing are forgiven. */
export function parseTimeOfDay(value: unknown): TimeOfDay | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim().toLowerCase();
  return TIMES_OF_DAY.find((t) => t === v);
}

/** The time to start with: the URL flag wins, then the stored choice, then midday. */
export function resolveInitialTime(flag: TimeOfDay | undefined, stored: unknown): TimeOfDay {
  return flag ?? parseTimeOfDay(stored) ?? DEFAULT_TIME;
}

/** `dir` steps along dawn, midday, golden hour, night (wrapping). */
export function nextTime(time: TimeOfDay, dir: 1 | -1 = 1): TimeOfDay {
  const n = TIMES_OF_DAY.length;
  return TIMES_OF_DAY[(TIMES_OF_DAY.indexOf(time) + dir + n) % n] as TimeOfDay;
}

/** The look in transition: `progress` 0..1 eased, from one lighting to another. */
export interface Transition {
  from: Lighting;
  to: Lighting;
  progress: number;
}

/** Advances a transition by `dt` seconds and returns the lighting to show. */
export function stepTransition(tr: Transition, dt: number): Lighting {
  tr.progress = Math.min(1, tr.progress + dt / TRANSITION_SECONDS);
  return tr.progress >= 1 ? tr.to : blendLighting(tr.from, tr.to, easeInOut(tr.progress));
}
