/**
 * URL flags read at launch (dev affordances, no gameplay). Pure: take the query string, return plain values.
 *
 *   ?sector=none          no sector besides Act 1 is loaded
 *   ?sector=colon,city-core  the named sectors (comma separated; they load in KNOWN_SECTORS order); no flag = DEFAULT_SECTORS
 *   ?time=night           start at dawn | midday | golden-hour | night (overrides the saved choice)
 *   ?textures=off        keep the flat vertex-colour look (default: procedural textures on buildings, roads and ground)
 *   ?signals=off         no traffic signals (no simulator, heads or overlay); ?glints=off  no skyline glints (profiling switches)
 *   ?spawn=2400,1000      Tito starts at that spec point (x east, y north, metres); a landmark id still works (player plugin)
 */
import type { Vec2 } from '../world/vec.ts';
import { parseTimeOfDay, type TimeOfDay } from './time-of-day.ts';

/** Every sector id the game can load next to Act 1, in load order: where two sectors overlap, the earlier one owns the overlap. */
export const KNOWN_SECTORS: readonly string[] = ['city-core', 'colon', 'pacific-locks'];
/** Sectors built outside Act 1 that load by default (the director wants to see them): all of them. */
export const DEFAULT_SECTORS: readonly string[] = KNOWN_SECTORS;

/**
 * Sector ids to load next to Act 1. Unknown ids are ignored; `none` (or `0` / `off` / `false`) loads none. The result is always
 * in KNOWN_SECTORS order whatever the order of the URL, so `?sector=a,b` and `?sector=b,a` build the same world.
 */
export function parseSectorFlag(search: string): string[] {
  const params = new URLSearchParams(search);
  if (!params.has('sector')) return [...DEFAULT_SECTORS];
  const v = (params.get('sector') ?? '').trim().toLowerCase();
  if (v === '') return [...DEFAULT_SECTORS];
  if (['none', '0', 'off', 'false', 'no'].includes(v)) return [];
  const asked = new Set(v.split(',').map((s) => s.trim()));
  return KNOWN_SECTORS.filter((s) => asked.has(s));
}

/** `?spawn=x,y` as a spec point, or undefined when the value is not two finite numbers (a landmark id, for instance). */
export function parseSpawnPoint(value: string | null): Vec2 | undefined {
  if (!value) return undefined;
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(value);
  if (!m) return undefined;
  return { x: Number(m[1]), y: Number(m[2]) };
}

/** `?time=dawn|midday|golden-hour|night` as a time of day, or undefined when absent or not one of them (junk is ignored). */
export function parseTimeFlag(search: string): TimeOfDay | undefined {
  return parseTimeOfDay(new URLSearchParams(search).get('time'));
}

/** `?textures=off` (or `0` / `false` / `no` / `flat`) turns the procedural surface textures off; anything else, or no flag, leaves them on. */
export function parseTexturesFlag(search: string): boolean {
  const v = new URLSearchParams(search).get('textures');
  return !(v !== null && ['off', '0', 'false', 'no', 'flat'].includes(v.trim().toLowerCase()));
}

/** A feature that is on unless `?<name>=off` (or `0` / `false` / `no`): `?signals=off`, `?glints=off`. Profiling switches, not settings. */
export function parseFeatureFlag(search: string, name: string): boolean {
  const v = new URLSearchParams(search).get(name);
  return !(v !== null && ['off', '0', 'false', 'no'].includes(v.trim().toLowerCase()));
}
