/**
 * The night factor and everything that scales with it. Pure (no three.js, no DOM): the engine applies the numbers.
 *
 * ONE place turns the blended `Lighting.night` into the factor (`nightFactor`); every night feature (lit panes, street lamps,
 * lamp glow, headlamps, the headlight) reads that factor through the functions below, so they fade together with the time-of-day
 * transition. At factor 0 every function returns "off" exactly (0, or `false` for visibility) so nothing is drawn.
 */
import type { Lighting } from './time-of-day.ts';

/** Factors below this count as day (the eased blend never lands exactly on 0 mid-frame, but a snap avoids drawing invisible work). */
export const NIGHT_EPSILON = 0.002;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 0 by day, 1 at night, in between during a transition: the blended `Lighting.night`, clamped, with a snap to exact 0 / 1. */
export function nightFactor(lighting: Pick<Lighting, 'night'>): number {
  const n = clamp01(Number.isFinite(lighting.night) ? lighting.night : 0);
  return n < NIGHT_EPSILON ? 0 : n > 1 - NIGHT_EPSILON ? 1 : n;
}

/** Whether the night-only objects (lamps, glow, headlight) are drawn at all. */
export const nightVisible = (n: number): boolean => n > 0;

/** `emissiveIntensity` of the shared facade material: the emissive map of lit panes times this. Exactly 0 by day. */
export const WINDOW_EMISSIVE = 1.4;
export const windowEmissiveIntensity = (n: number): number => (n > 0 ? WINDOW_EMISSIVE * clamp01(n) : 0);

/** Street lamp head colour scale and lamp-glow opacity. */
export const LAMP_HEAD_SCALE = 1;
export const lampHeadScale = (n: number): number => (n > 0 ? LAMP_HEAD_SCALE * clamp01(n) : 0);
export const GLOW_OPACITY = 0.45;
export const glowOpacity = (n: number): number => (n > 0 ? GLOW_OPACITY * clamp01(n) : 0);

/** Skyline glints (sim/skyline-glints.ts): deliberately faint, so a far tower reads as a few specks of light. */
export const GLINT_OPACITY = 0.35;
export const glintOpacity = (n: number): number => (n > 0 ? GLINT_OPACITY * clamp01(n) : 0);

/** The car's two lamp meshes keep their day look (0.6) and burn brighter at night. */
export const HEADLAMP_DAY = 0.6;
export const HEADLAMP_NIGHT = 3;
export const headlampEmissive = (n: number): number => HEADLAMP_DAY + (HEADLAMP_NIGHT - HEADLAMP_DAY) * clamp01(n);

/** The one real light of the game's night: the player car's spot light (candela; physical units, decay 2). */
export const HEADLIGHT_INTENSITY = 260;
export const headlightIntensity = (n: number): number => (n > 0 ? HEADLIGHT_INTENSITY * clamp01(n) : 0);
