const TAU = 2 * Math.PI;
const RADIUS = 6;
export const ORBIT_PERIOD_MS = 2800;

/** Rigid, centered triangle on a sphere, rotated as one before orthographic projection. */
export function thinkingOrbit(elapsedMs: number) {
  const spin = TAU * elapsedMs / ORBIT_PERIOD_MS;
  const precession = TAU * elapsedMs / 18_000;
  // Keep the ellipse away from edge-on: projected pair separation is at least
  // sqrt(3) * RADIUS * cos(maxTilt), even while its principal axis turns.
  const tilt = 0.64 + 0.24 * Math.sin(precession);
  const azimuth = 0.64 * Math.sin(precession * 0.7 + 0.3);
  const ct = Math.cos(tilt), st = Math.sin(tilt);
  const ca = Math.cos(azimuth), sa = Math.sin(azimuth);
  return [0, 1, 2].map((index) => {
    const phase = spin + index * TAU / 3;
    const x = RADIUS * Math.cos(phase);
    const y = RADIUS * Math.sin(phase);
    const z = y * st;
    const depth = z / RADIUS;
    return {
      x: x * ca - y * ct * sa,
      y: x * sa + y * ct * ca,
      z,
      scale: 1 + 0.15 * depth,
      opacity: 0.88 + 0.14 * depth,
    };
  });
}
