/**
 * A sector built on its own (docs/map-reshape/03-technical/12-sectors-and-streaming.md; run 2026-11-27): the same
 * street / city / walk pipeline as Act 1 (buildWorldData), run on the rect of one profiled district instead of the
 * active area. There is no second generator: only the rect, the profiles and the street styles it is given differ.
 *
 *   rect      the district's grid box on the whole map, padded by one grid cell (the size of one stair step of the
 *             grid, the same smoothing the section outline uses), clamped to the map
 *   profiles  the section profile of that district only (a profile with no `street_styles` binding belongs to a
 *             sector build, never to the Act 1 build)
 *   styles    street_styles reduced to that district, `style: section`; its land use comes from the profile
 *             (`parks.green_share`), the only source of the park share
 */
import type { Rect } from './geometry.ts';
import type { SectionProfile, StreetStyleDistrict, WorldSpec } from './spec.ts';
import { districtBox } from './streets/region.ts';

export class SectorBuildError extends Error {}

/** The profiles the Act 1 build uses: those whose district is bound with `style: section` in street_styles. */
export function act1Profiles(spec: WorldSpec, all: Record<string, SectionProfile>): Record<string, SectionProfile> {
  const out: Record<string, SectionProfile> = {};
  for (const [id, p] of Object.entries(all)) if (spec.streetStyles.districts[p.district]?.style === 'section') out[id] = p;
  return out;
}

export interface SectorTarget {
  district: string;
  profile: SectionProfile;
  rect: Rect;
}

/** The profile of `district` among `all` and the rect it is built on. Throws when either is missing. */
export function sectorTarget(spec: WorldSpec, all: Record<string, SectionProfile>, district: string): SectorTarget {
  const profile = Object.values(all).find((p) => p.district === district);
  if (!profile) throw new SectorBuildError(`sector build: no section profile names district "${district}" (section_profiles:)`);
  const whole: Rect = { minX: 0, maxX: spec.bounds.width, minY: 0, maxY: spec.bounds.height };
  const box = districtBox(spec, district, whole);
  if (!box) throw new SectorBuildError(`sector build: district "${district}" has no cell on the grid`);
  const m = spec.bounds.cellSize;
  const rect: Rect = { minX: Math.max(0, box.minX - m), maxX: Math.min(whole.maxX, box.maxX + m), minY: Math.max(0, box.minY - m), maxY: Math.min(whole.maxY, box.maxY + m) };
  return { district, profile, rect };
}

/** street_styles reduced to the sector's district (section style, land use from the profile). Everything else of the spec is kept. */
export function sectorSpec(spec: WorldSpec, profile: SectionProfile): WorldSpec {
  const parks = profile.parks as { green_share?: number } | undefined;
  const style: StreetStyleDistrict = {
    style: 'section',
    reference: [],
    landUse: { park: parks?.green_share ?? 0, court: 0 },
    realismExemptReason: `sector build of profile ${profile.id}: no street-metrics.yaml sector is frozen for it`,
  };
  return { ...spec, streetStyles: { ...spec.streetStyles, districts: { [profile.district]: style } } };
}
