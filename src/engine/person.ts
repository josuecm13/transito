import { SphereGeometry, type BufferGeometry } from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { bodyHeight, type HumanBody } from '../sim/body.ts';

/**
 * The look of a person (the player and the pedestrians): a short oval body with a round head on top, instead of a plain capsule.
 * Purely visual: the physics collider stays the capsule of `HumanBody`, so both span the same height (feet on the ground, top of
 * the head at `bodyHeight`) and never wider than the capsule. Geometries are centred on the capsule centre, like the capsule was.
 */
export const PERSON = {
  /** Head radius as a share of the full height. */
  headShare: 0.17,
  /** Body (oval) height as a share of the full height: shorter than the capsule's torso, so the head reads as a head. */
  bodyShare: 0.68,
} as const;

/** The oval body: an ellipsoid as wide as the capsule, from the feet up to `bodyShare` of the height. */
export function personBodyGeometry(b: HumanBody): BufferGeometry {
  const h = bodyHeight(b);
  const g = new SphereGeometry(1, 16, 12);
  g.scale(b.radius, (PERSON.bodyShare * h) / 2, b.radius);
  g.translate(0, (PERSON.bodyShare * h) / 2 - h / 2, 0);
  return g;
}

/** The round head: a sphere on top of the body, its top at the full height. */
export function personHeadGeometry(b: HumanBody): BufferGeometry {
  const h = bodyHeight(b);
  const r = PERSON.headShare * h;
  const g = new SphereGeometry(r, 14, 10);
  g.translate(0, h - r - h / 2, 0);
  return g;
}

/** Body and head as one geometry (one colour; for the instanced pedestrians). */
export function personGeometry(b: HumanBody): BufferGeometry {
  const body = personBodyGeometry(b);
  const head = personHeadGeometry(b);
  const merged = mergeGeometries([body, head]);
  body.dispose();
  head.dispose();
  if (!merged) throw new Error('personGeometry: merge failed');
  return merged;
}

/** Centre height (m above the feet) and radius of the head, for attaching a face marker. */
export function headOf(b: HumanBody): { centerY: number; radius: number } {
  const h = bodyHeight(b);
  const r = PERSON.headShare * h;
  return { centerY: h - r, radius: r };
}
