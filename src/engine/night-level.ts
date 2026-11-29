/** The night factor the scene currently shows (0 day .. 1 night). Set by engine/night-lights.ts; read by things built later (a sector loaded at night). */
let level = 0;
export const currentNight = (): number => level;
export function setCurrentNight(n: number): void {
  level = n;
}
