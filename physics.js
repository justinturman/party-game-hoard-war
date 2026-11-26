// Shared by the game server (server.js loads this file) and by the phone screen (view.js),
// so both work out movement the same way. Plain script: it puts everything on HW.
// The world is 1000 x 1000 units. The arena is a circle in the middle of it.
(function (root) {
  const C = 500; // centre of the arena
  const ARENA_R = 500;
  const TERR_R = 60; // radius of a player's territory
  const TERR_RING = 440; // territory centres sit on a ring this far from the centre
  const AV_R = 16; // avatar radius
  const PICK_R = 34; // how close you must be to grab an item
  const TAG_R = 46; // how close you must be to snatch an item from a carrier
  const INNER_R = 370; // items and rocks stay inside this radius (clear of the territories)
  const SLOTS = 20;
  const BASE_SPEED = 210; // units per second
  const BOOST = 1.6;
  const HEAVY = 0.6;

  const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

  // Territory slots go around the rim, slot 0 at the top
  function slotCenter(slot) {
    const a = ((-90 + slot * (360 / SLOTS)) * Math.PI) / 180;
    return { x: C + TERR_RING * Math.cos(a), y: C + TERR_RING * Math.sin(a) };
  }

  function clampArena(x, y) {
    const dx = x - C;
    const dy = y - C;
    const d = Math.hypot(dx, dy);
    const max = ARENA_R - AV_R;
    if (d <= max) return { x, y };
    return { x: C + (dx / d) * max, y: C + (dy / d) * max };
  }

  function pushOut(x, y, obstacles) {
    for (let pass = 0; pass < 2; pass++) {
      for (const o of obstacles || []) {
        const min = o.r + AV_R;
        let dx = x - o.x;
        let dy = y - o.y;
        let d = Math.hypot(dx, dy);
        if (d >= min) continue;
        if (d < 0.001) {
          dx = 0;
          dy = -1;
          d = 1;
        }
        x = o.x + (dx / d) * min;
        y = o.y + (dy / d) * min;
      }
    }
    return { x, y };
  }

  // Puts a position inside the arena and outside the rocks
  function fit(x, y, obstacles) {
    let p = clampArena(x, y);
    p = pushOut(p.x, p.y, obstacles);
    return clampArena(p.x, p.y);
  }

  function speedFor(boosted, heavy, stunned) {
    if (stunned) return 0;
    return BASE_SPEED * (boosted ? BOOST : 1) * (heavy ? HEAVY : 1);
  }

  // One step of walking in direction (dx, dy), whose length is 0 to 1
  function moveStep(x, y, dx, dy, speed, dt, obstacles) {
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      dx /= len;
      dy /= len;
    }
    return fit(x + dx * speed * dt, y + dy * speed * dt, obstacles);
  }

  const inTerritory = (x, y, slot, margin) => {
    const c = slotCenter(slot);
    return dist(x, y, c.x, c.y) < TERR_R - (margin === undefined ? 8 : margin);
  };

  root.HW = {
    C, ARENA_R, TERR_R, TERR_RING, AV_R, PICK_R, TAG_R, INNER_R, SLOTS, BASE_SPEED, BOOST, HEAVY,
    dist, slotCenter, clampArena, pushOut, fit, speedFor, moveStep, inTerritory,
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
