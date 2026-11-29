/**
 * Debug-mode fog (dev tool). Pure: the plugin reads the scene fog range, writes what these return.
 * The time of day owns the fog and rewrites it on every change; debug mode shows that fog by default
 * and can push it out of range (toggle) to see the whole isthmus from the overview pose.
 */
export interface FogRange {
  near: number;
  far: number;
}

export interface DebugFog {
  /** True: the regular time-of-day fog shows in debug mode. False: it is pushed out of range. */
  on: boolean;
  /** The time-of-day range under the override, as last seen. */
  base: FogRange;
  /** The range debug mode last wrote over the time-of-day fog; undefined while nothing is overridden. */
  applied: FogRange | undefined;
}

const copy = (r: FogRange): FogRange => ({ near: r.near, far: r.far });

export function sameRange(a: FogRange, b: FogRange): boolean {
  return a.near === b.near && a.far === b.far;
}

/** Entering debug mode: fog on, nothing overridden yet. */
export function enterDebugFog(current: FogRange): DebugFog {
  return { on: true, base: copy(current), applied: undefined };
}

export function toggleDebugFog(state: DebugFog): DebugFog {
  return { ...state, on: !state.on };
}

/**
 * The time-of-day fog under the debug override: whatever the scene holds, unless it still holds what
 * debug mode wrote (then the saved base). A time-of-day change rewrites the scene fog, so it wins.
 */
export function underlyingFog(state: DebugFog, current: FogRange): FogRange {
  return copy(state.applied && sameRange(current, state.applied) ? state.base : current);
}

/** The fog range debug mode shows: the time-of-day range when the toggle is on, `far` when it is off. */
export function debugFogRange(on: boolean, timeOfDay: FogRange, far: FogRange): FogRange {
  return copy(on ? timeOfDay : far);
}

/** One debug frame: the range to write into the scene fog and the state after writing it. */
export function debugFogFrame(state: DebugFog, current: FogRange, far: FogRange): { state: DebugFog; apply: FogRange } {
  const base = underlyingFog(state, current);
  const apply = debugFogRange(state.on, base, far);
  return { state: { on: state.on, base, applied: state.on ? undefined : copy(apply) }, apply };
}

/** Leaving debug mode: the range to restore, the time-of-day fog in either toggle state. */
export function leaveDebugFog(state: DebugFog, current: FogRange): FogRange {
  return underlyingFog(state, current);
}
