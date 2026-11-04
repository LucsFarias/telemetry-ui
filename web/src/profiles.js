/**
 * profiles.js
 * Built-in movement profiles, copied from ssl-embedded python/profiles/*.json so the
 * Testing page and testMenu.py run the same tests. Format: duration in seconds.
 */

export const BUILTIN_PROFILES = {
  rest: {
    description: "T0: robot still for 60 s (gyro bias, noise and heading drift, odometry drift)",
    loops: 1,
    steps: [{ vx: 0, vy: 0, w: 0, duration: 60 }],
  },
  forward_back: {
    description: "1 m forward and back at 0.5 m/s",
    loops: 1,
    steps: [
      { vx: 0.5, vy: 0, w: 0, duration: 2 },
      { vx: 0, vy: 0, w: 0, duration: 1.5 },
      { vx: -0.5, vy: 0, w: 0, duration: 2 },
      { vx: 0, vy: 0, w: 0, duration: 1.5 },
    ],
  },
  spin: {
    description: "One full turn each way at 2 rad/s (on the floor: gyro × wheels)",
    loops: 1,
    steps: [
      { vx: 0, vy: 0, w: 2, duration: 3.1416 },
      { vx: 0, vy: 0, w: 0, duration: 1.5 },
      { vx: 0, vy: 0, w: -2, duration: 3.1416 },
      { vx: 0, vy: 0, w: 0, duration: 1.5 },
    ],
  },
  square: {
    description: "1 m velocity square without rotation at 0.5 m/s",
    loops: 1,
    steps: [
      { vx: 0.5, vy: 0, w: 0, duration: 2 },
      { vx: 0, vy: 0, w: 0, duration: 1 },
      { vx: 0, vy: 0.5, w: 0, duration: 2 },
      { vx: 0, vy: 0, w: 0, duration: 1 },
      { vx: -0.5, vy: 0, w: 0, duration: 2 },
      { vx: 0, vy: 0, w: 0, duration: 1 },
      { vx: 0, vy: -0.5, w: 0, duration: 2 },
      { vx: 0, vy: 0, w: 0, duration: 1 },
    ],
  },
};
