import fs from 'node:fs';
import vm from 'node:vm';

const INVALID_MOVE = 'INVALID_MOVE';

// The movement rules are shared with the phone screen (public/physics.js)
const sandbox = {};
vm.runInNewContext(fs.readFileSync(new URL('./public/physics.js', import.meta.url), 'utf8'), sandbox);
export const HW = sandbox.HW;

export const config = {
  now: () => Date.now(), // tests replace these two
  random: () => Math.random(),
  goDelayMs: 3000, // "3, 2, 1, GO!" before a game starts
  yoinkMs: 30000, // how long Yoink Mode lasts
  boostMs: 6000, // a speed power-up
  welcomeBoostMs: 8000, // a catch-up boost for players who join a game in progress
  stunMs: 2500, // after a bomb goes off in your hands
  bombFuseMs: 7000, // how long you can hold a bomb
  safeMs: 2000, // an item that was just dropped off or snatched can't be taken again for this long
  idleMs: 25000, // a phone that has been silent this long has left
  maxGameMs: 8 * 60 * 1000, // a game never lasts longer than this
  lateJoinItems: 3, // extra items when someone joins a game in progress
  maxItems: 60,
};

export const SEATS = 20;

// ---- Items: normal objects, golden treasures (worth 3), heavy things (worth 2, slow you down)
// and bombs (explode if you hold them too long) ----
export const KINDS = {
  n: { value: 1, emojis: ['🍕', '🎸', '🧦', '🍩', '📚', '🎈', '🍌', '🔑', '🧸', '🍎', '🦆', '🥨', '🎲', '🧀', '🪁', '🥁', '🧢', '🎺', '🍪', '🛼'] },
  g: { value: 3, emojis: ['🏆', '💎', '👑'] },
  h: { value: 2, emojis: ['🛋️', '📺', '🧱', '🗿'] },
  b: { value: 1, emojis: ['💣'] },
};
// Every player gets their own avatar
export const AVATARS = ['🦊', '🐸', '🐙', '🦄', '🐯', '🐼', '🐨', '🐵', '🐧', '🦉', '🐢', '🦖', '🐝', '🦋', '🐬', '🦈', '🐺', '🦁', '🐮', '🐷'];
const YOINK_EMOJI = '🧲';
const SPEED_EMOJI = '⚡';

const rf = () => config.random();
const rnd = (n) => Math.floor(rf() * n);
const r1 = (n) => Math.round(n * 10) / 10;
const pickOf = (list) => list[rnd(list.length)];

// ---- State helpers ----
const activeIds = (G) => G.seats.filter((id) => G.players[id]);
const seated = (G, id) => id != null && G.seats.includes(id);
const yoinkOn = (G, now) => G.yoinkUntil > now;

function scoreOf(G, id) {
  let points = 0;
  let items = 0;
  for (const it of Object.values(G.items)) {
    if (it.w === 't' && it.o === id) {
      points += KINDS[it.k].value;
      items++;
    }
  }
  return { points, items };
}

function ev(G, now, type, props = {}) {
  const e = { n: ++G.evSeq, t: now, type, ...props };
  if (props.a && G.players[props.a]) e.ae = G.players[props.a].emoji;
  if (props.b && G.players[props.b]) e.be = G.players[props.b].emoji;
  G.events.push(e);
  if (G.events.length > 14) G.events.shift();
}

function newState(numPlayers) {
  return {
    phase: 'lobby', // lobby (waiting for two players), playing, results
    round: 0,
    seats: Array.from({ length: numPlayers }, (_, i) => String(i)),
    players: {}, // only the players who are here
    items: {},
    specials: [], // the Yoink and speed pick-ups lying on the field
    obstacles: [],
    nextId: 1,
    evSeq: 0,
    events: [],
    yoinkUntil: 0,
    yoinkBy: null,
    nextYoinkAt: 0,
    nextSpeedAt: 0,
    goAt: 0,
    startedAt: 0,
    results: null,
    reason: null,
  };
}

// ---- Placing things on the field ----
function randomSpot(G, apart = true) {
  let spot = null;
  for (let i = 0; i < 40; i++) {
    const r = Math.sqrt(rf()) * HW.INNER_R;
    const a = rf() * Math.PI * 2;
    const x = r1(HW.C + r * Math.cos(a));
    const y = r1(HW.C + r * Math.sin(a));
    if (G.obstacles.some((o) => HW.dist(x, y, o.x, o.y) < o.r + 26)) continue;
    spot = { x, y };
    const crowded = Object.values(G.items).some((it) => it.w === 'f' && HW.dist(x, y, it.x, it.y) < 36);
    if (!apart || !crowded) return spot;
  }
  return spot || { x: HW.C, y: HW.C };
}

function pickKind() {
  const r = rf();
  return r < 0.66 ? 'n' : r < 0.76 ? 'g' : r < 0.9 ? 'h' : 'b';
}

function spawnItem(G) {
  const k = pickKind();
  const { x, y } = randomSpot(G);
  const id = `i${G.nextId++}`;
  G.items[id] = { id, e: pickOf(KINDS[k].emojis), k, x, y, w: 'f', o: null, s: 0, pa: 0 };
  return G.items[id];
}

function spawnSpecial(G, kind, now) {
  const { x, y } = randomSpot(G, false);
  G.specials.push({
    id: `s${G.nextId++}`,
    k: kind,
    e: kind === 'yoink' ? YOINK_EMOJI : SPEED_EMOJI,
    x,
    y,
    until: now + (kind === 'yoink' ? 25000 : 20000), // not collected in time: it disappears
  });
}

function makeObstacles() {
  const list = [];
  const want = 4 + rnd(3);
  for (let tries = 0; list.length < want && tries < 80; tries++) {
    const r = 120 + rf() * 200;
    const a = rf() * Math.PI * 2;
    const o = { x: r1(HW.C + r * Math.cos(a)), y: r1(HW.C + r * Math.sin(a)), r: 26 + rnd(15) };
    if (list.every((q) => HW.dist(o.x, o.y, q.x, q.y) > o.r + q.r + 60)) list.push(o);
  }
  return list;
}

// The free territory slot that is farthest from the taken ones
function farthestFreeSlot(G) {
  const taken = activeIds(G).map((id) => G.players[id].slot);
  if (!taken.length) return 0;
  let best = 0;
  let bestScore = -1;
  for (let s = 0; s < HW.SLOTS; s++) {
    if (taken.includes(s)) continue;
    const score = Math.min(...taken.map((t) => Math.min(Math.abs(s - t), HW.SLOTS - Math.abs(s - t))));
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

function placeAtHome(p) {
  const c = HW.slotCenter(p.slot);
  p.x = r1(c.x);
  p.y = r1(c.y);
}

function addPlayer(G, id, now) {
  const used = activeIds(G).map((i) => G.players[i].emoji);
  const free = AVATARS.filter((e) => !used.includes(e));
  const p = {
    emoji: pickOf(free.length ? free : AVATARS),
    slot: farthestFreeSlot(G),
    x: 0,
    y: 0,
    t: now, // when the last position was accepted
    budget: 0, // how far the player may still walk (stops cheating and lag spikes)
    carry: null,
    noPickUntil: 0,
    stealUntil: 0,
    boostUntil: 0,
    stunUntil: 0,
    lastSeen: now,
    steals: 0,
  };
  placeAtHome(p);
  p.budget = HW.BASE_SPEED * 0.5;
  G.players[id] = p;
  return p;
}

// ---- Starting, stopping and ending ----
function startGame(G, now) {
  G.round += 1;
  G.phase = 'playing';
  G.reason = null;
  G.results = null;
  G.items = {};
  G.specials = [];
  G.yoinkUntil = 0;
  G.yoinkBy = null;
  G.obstacles = makeObstacles();
  const ids = activeIds(G);
  ids.forEach((id, i) => {
    const p = G.players[id];
    p.slot = Math.round((i * HW.SLOTS) / ids.length) % HW.SLOTS; // spread evenly round the rim
    placeAtHome(p);
    p.carry = null;
    p.noPickUntil = 0;
    p.stealUntil = 0;
    p.boostUntil = 0;
    p.stunUntil = 0;
    p.steals = 0;
    p.t = now;
    p.lastSeen = now;
    p.budget = HW.BASE_SPEED * 0.5;
  });
  const count = Math.max(14, Math.min(config.maxItems, 6 + 5 * ids.length));
  for (let i = 0; i < count; i++) spawnItem(G);
  G.goAt = now + config.goDelayMs;
  G.startedAt = G.goAt;
  G.nextYoinkAt = G.goAt + 15000 + rnd(15000);
  G.nextSpeedAt = G.goAt + 8000 + rnd(8000);
  ev(G, now, 'start');
}

// Fewer than two players: the game stops and waits
function stopGame(G, now) {
  G.phase = 'lobby';
  G.items = {};
  G.specials = [];
  G.obstacles = [];
  G.yoinkUntil = 0;
  G.yoinkBy = null;
  G.results = null;
  G.reason = null;
  for (const id of activeIds(G)) {
    const p = G.players[id];
    p.carry = null;
    placeAtHome(p);
  }
  ev(G, now, 'stop');
}

function finish(G, now, reason) {
  const rows = activeIds(G).map((id) => {
    const sc = scoreOf(G, id);
    return { id, emoji: G.players[id].emoji, points: sc.points, items: sc.items, steals: G.players[id].steals };
  });
  rows.sort((a, b) => b.points - a.points || b.items - a.items);
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    r.rank = prev && prev.points === r.points && prev.items === r.items ? prev.rank : i + 1;
  });
  G.results = rows;
  G.reason = reason;
  G.phase = 'results';
  G.yoinkUntil = 0;
  G.yoinkBy = null;
  G.specials = [];
  ev(G, now, 'end', { win: rows.filter((r) => r.rank === 1 && r.points > 0).map((r) => r.id) });
}

// The game is over when every item is in a territory. During Yoink Mode it only ends when
// one player holds them all. A game also ends if it runs too long.
function checkEnd(G, now) {
  if (G.phase !== 'playing' || now < G.goAt) return;
  if (now - G.goAt > config.maxGameMs) return finish(G, now, 'time');
  const all = Object.values(G.items);
  if (!all.length || all.some((it) => it.w !== 't')) return;
  if (!yoinkOn(G, now)) return finish(G, now, 'allHome');
  const owners = new Set(all.map((it) => it.o));
  if (owners.size === 1) finish(G, now, 'monopoly');
}

// ---- Players coming and going ----
function placeNear(G, p) {
  const d = HW.dist(p.x, p.y, HW.C, HW.C);
  const k = d > HW.INNER_R ? HW.INNER_R / d : 1;
  return HW.fit(HW.C + (p.x - HW.C) * k, HW.C + (p.y - HW.C) * k, G.obstacles);
}

function removePlayer(G, id, now, why) {
  const p = G.players[id];
  if (!p) return;
  ev(G, now, 'left', { a: id, why });
  // what they carried is dropped where they stood
  if (p.carry && G.items[p.carry]) {
    const it = G.items[p.carry];
    const spot = placeNear(G, p);
    Object.assign(it, { w: 'f', o: null, x: r1(spot.x), y: r1(spot.y), pa: 0 });
  }
  // the items in their territory are scattered round the field
  for (const it of Object.values(G.items)) {
    if (it.w === 't' && it.o === id) {
      const spot = randomSpot(G);
      Object.assign(it, { w: 'f', o: null, x: spot.x, y: spot.y, pa: 0 });
    }
  }
  delete G.players[id];
}

// After someone has left: too few players stops the game
function afterLeave(G, now) {
  if (G.phase !== 'lobby' && activeIds(G).length < 2) return stopGame(G, now);
  checkEnd(G, now);
}

// ---- Things that happen with the passing of time (checked whenever anybody does anything) ----
function sweep(G, now) {
  for (const id of activeIds(G)) {
    if (now - G.players[id].lastSeen > config.idleMs) removePlayer(G, id, now, 'idle');
  }
  if (G.phase !== 'lobby' && activeIds(G).length < 2) return stopGame(G, now);
  if (G.phase !== 'playing' || now < G.goAt) return;

  // a bomb held too long goes off
  for (const it of Object.values(G.items)) {
    if (it.k === 'b' && it.w === 'c' && now - it.pa > config.bombFuseMs) {
      const carrier = G.players[it.o];
      ev(G, now, 'boom', { a: it.o, x: carrier ? carrier.x : 0, y: carrier ? carrier.y : 0 });
      if (carrier) {
        carrier.carry = null;
        carrier.stunUntil = now + config.stunMs;
      }
      const spot = randomSpot(G);
      Object.assign(it, { w: 'f', o: null, x: spot.x, y: spot.y, pa: 0 });
    }
  }

  // Yoink Mode runs out
  if (G.yoinkUntil && now >= G.yoinkUntil) {
    G.yoinkUntil = 0;
    G.yoinkBy = null;
    G.nextYoinkAt = now + 20000 + rnd(20000);
    ev(G, now, 'yoinkEnd');
  }

  // pick-ups that nobody took disappear; new ones turn up from time to time
  const before = G.specials.length;
  const hadYoink = G.specials.some((s) => s.k === 'yoink');
  G.specials = G.specials.filter((s) => s.until > now);
  if (G.specials.length !== before && hadYoink && !G.specials.some((s) => s.k === 'yoink')) {
    G.nextYoinkAt = now + 5000 + rnd(8000);
  }
  if (!yoinkOn(G, now) && !G.specials.some((s) => s.k === 'yoink') && now >= G.nextYoinkAt) {
    spawnSpecial(G, 'yoink', now);
    ev(G, now, 'yoinkAppears');
  }
  if (G.specials.filter((s) => s.k === 'speed').length < 2 && now >= G.nextSpeedAt) {
    spawnSpecial(G, 'speed', now);
    G.nextSpeedAt = now + 9000 + rnd(9000);
  }
  checkEnd(G, now);
}

// ---- What happens when a player is at a spot ----
function speedOf(G, p, now) {
  const heavy = p.carry && G.items[p.carry] && G.items[p.carry].k === 'h';
  return HW.speedFor(p.boostUntil > now, !!heavy, p.stunUntil > now);
}

function interact(G, id, now) {
  const p = G.players[id];

  // pick-ups lying on the field
  for (const sp of [...G.specials]) {
    if (HW.dist(p.x, p.y, sp.x, sp.y) >= HW.PICK_R) continue;
    G.specials = G.specials.filter((s) => s !== sp);
    if (sp.k === 'yoink') {
      G.yoinkUntil = now + config.yoinkMs;
      G.yoinkBy = id;
      ev(G, now, 'yoink', { a: id, x: sp.x, y: sp.y });
    } else {
      p.boostUntil = now + config.boostMs;
      ev(G, now, 'boost', { a: id, x: sp.x, y: sp.y });
    }
  }

  // drop off what you carry in your own territory
  if (p.carry && HW.inTerritory(p.x, p.y, p.slot)) {
    const it = G.items[p.carry];
    Object.assign(it, { w: 't', o: id, x: 0, y: 0, s: now + config.safeMs });
    p.carry = null;
    ev(G, now, 'drop', { a: id, e: it.e, k: it.k, v: KINDS[it.k].value, x: p.x, y: p.y });
  }

  const stunned = p.stunUntil > now;

  // pick up the nearest item (one at a time)
  if (!p.carry && !stunned && now >= p.noPickUntil) {
    let best = null;
    let bestD = HW.PICK_R;
    for (const it of Object.values(G.items)) {
      if (it.w !== 'f') continue;
      const d = HW.dist(p.x, p.y, it.x, it.y);
      if (d < bestD) {
        best = it;
        bestD = d;
      }
    }
    if (best) {
      Object.assign(best, { w: 'c', o: id, pa: now });
      p.carry = best.id;
      ev(G, now, 'pickup', { a: id, e: best.e, k: best.k, x: p.x, y: p.y });
    }
  }

  // Yoink Mode: take items from other players' territories and from players carrying them
  if (yoinkOn(G, now) && !stunned) {
    if (!p.carry && now >= p.stealUntil) {
      for (const qid of activeIds(G)) {
        const q = G.players[qid];
        if (qid === id || !HW.inTerritory(p.x, p.y, q.slot)) continue;
        const loot = Object.values(G.items)
          .filter((it) => it.w === 't' && it.o === qid && it.s <= now)
          .sort((a, b) => KINDS[b.k].value - KINDS[a.k].value || rf() - 0.5)[0];
        if (!loot) continue;
        Object.assign(loot, { w: 'c', o: id, s: now + config.safeMs, pa: now });
        p.carry = loot.id;
        p.stealUntil = now + 800;
        p.steals++;
        ev(G, now, 'steal', { a: id, b: qid, e: loot.e, x: p.x, y: p.y });
        break;
      }
    }
    for (const qid of activeIds(G)) {
      const q = G.players[qid];
      if (qid === id || HW.dist(p.x, p.y, q.x, q.y) >= HW.TAG_R) continue;
      // whoever has empty hands takes it from the one who is carrying
      const thief = !p.carry && q.carry ? p : p.carry && !q.carry ? q : null;
      if (!thief) continue;
      const victim = thief === p ? q : p;
      const thiefId = thief === p ? id : qid;
      const victimId = thief === p ? qid : id;
      const it = G.items[victim.carry];
      if (!it || it.s > now || thief.stunUntil > now || now < thief.noPickUntil) continue;
      thief.carry = it.id;
      victim.carry = null;
      Object.assign(it, { o: thiefId, s: now + config.safeMs }); // a bomb keeps ticking
      victim.noPickUntil = now + 1500;
      thief.steals++;
      ev(G, now, 'mug', { a: thiefId, b: victimId, e: it.e, x: thief.x, y: thief.y });
      break;
    }
  }
  checkEnd(G, now);
}

// ---- The game ----
export const game = {
  name: 'hoard-wars',
  minPlayers: 20,
  maxPlayers: 20,

  setup: ({ ctx }) => newState(ctx.numPlayers),

  turn: { activePlayers: { all: null } },

  moves: {
    // A phone opens the game: the player is now here
    join: {
      client: false,
      move: ({ G, playerID }) => {
        const now = config.now();
        if (!seated(G, playerID) || G.players[playerID]) return INVALID_MOVE;
        sweep(G, now);
        addPlayer(G, playerID, now);
        const n = activeIds(G).length;
        ev(G, now, 'join', { a: playerID });
        if (G.phase === 'lobby' && n >= 2) startGame(G, now); // two players: a new game begins
        else if (G.phase === 'playing') {
          // a catch-up boost, and a few more things to fetch
          G.players[playerID].boostUntil = now + config.welcomeBoostMs;
          for (let i = 0; i < config.lateJoinItems && Object.keys(G.items).length < config.maxItems; i++) spawnItem(G);
        }
      },
    },

    // The player has left. Their territory is scattered round the field.
    leave: {
      client: false,
      move: ({ G, playerID }) => {
        const now = config.now();
        if (!G.players[playerID]) return INVALID_MOVE;
        removePlayer(G, playerID, now, 'left');
        sweep(G, now);
        afterLeave(G, now);
      },
    },

    // "I'm still here": a phone sends this every few seconds
    ping: {
      client: false,
      move: ({ G, playerID }) => {
        const now = config.now();
        if (!G.players[playerID]) return INVALID_MOVE;
        G.players[playerID].lastSeen = now;
        sweep(G, now);
      },
    },

    // The phone reports where its player is. The server checks the player has not moved
    // faster than allowed, then works out what happened there.
    pos: {
      client: false,
      move: ({ G, playerID }, x, y) => {
        const now = config.now();
        const p = G.players[playerID];
        if (!p || G.phase !== 'playing' || now < G.goAt) return INVALID_MOVE;
        if (!Number.isFinite(x) || !Number.isFinite(y)) return INVALID_MOVE;
        p.lastSeen = now;
        const dt = Math.min(1.5, Math.max(0, (now - p.t) / 1000));
        p.t = now;
        const speed = speedOf(G, p, now);
        p.budget = Math.min(speed * 0.8, p.budget + speed * dt);
        let nx = x;
        let ny = y;
        const d = HW.dist(p.x, p.y, x, y);
        if (speed === 0) {
          nx = p.x;
          ny = p.y;
        } else if (d > p.budget + 4) {
          const k = (p.budget + 4) / d; // too far: only as far as allowed
          nx = p.x + (x - p.x) * k;
          ny = p.y + (y - p.y) * k;
        }
        const f = HW.fit(nx, ny, G.obstacles);
        p.budget = Math.max(0, p.budget - HW.dist(p.x, p.y, f.x, f.y));
        p.x = r1(f.x);
        p.y = r1(f.y);
        interact(G, playerID, now);
        sweep(G, now);
      },
    },

    // Put down what you are carrying
    drop: {
      client: false,
      move: ({ G, playerID }) => {
        const now = config.now();
        const p = G.players[playerID];
        if (!p || G.phase !== 'playing' || !p.carry) return INVALID_MOVE;
        const it = G.items[p.carry];
        const spot = placeNear(G, p);
        Object.assign(it, { w: 'f', o: null, x: r1(spot.x), y: r1(spot.y), pa: 0 });
        p.carry = null;
        p.noPickUntil = now + 1500; // so you don't pick it straight up again
        p.lastSeen = now;
        sweep(G, now);
      },
    },

    // Anyone can start the next game from the results screen
    newGame: {
      client: false,
      move: ({ G, playerID }) => {
        const now = config.now();
        if (G.phase !== 'results' || !G.players[playerID]) return INVALID_MOVE;
        G.players[playerID].lastSeen = now;
        sweep(G, now);
        if (activeIds(G).length < 2) return stopGame(G, now);
        startGame(G, now);
      },
    },
  },

  // Everything on the field is public: it is a race you watch on the big screen
  playerView: ({ G, playerID }) => {
    const now = config.now();
    const mine = playerID != null ? G.players[playerID] : null;
    const players = activeIds(G).map((id) => {
      const p = G.players[id];
      const it = p.carry ? G.items[p.carry] : null;
      const sc = scoreOf(G, id);
      return {
        id,
        emoji: p.emoji,
        slot: p.slot,
        x: p.x,
        y: p.y,
        carry: it ? { e: it.e, k: it.k, pa: it.pa } : null,
        boostUntil: p.boostUntil,
        stunUntil: p.stunUntil,
        points: sc.points,
        items: sc.items,
        steals: p.steals,
      };
    });
    const me = mine
      ? (() => {
          const it = mine.carry ? G.items[mine.carry] : null;
          const sc = scoreOf(G, playerID);
          return {
            x: mine.x,
            y: mine.y,
            slot: mine.slot,
            emoji: mine.emoji,
            carry: it ? { e: it.e, k: it.k, pa: it.pa } : null,
            boostUntil: mine.boostUntil,
            stunUntil: mine.stunUntil,
            points: sc.points,
            items: sc.items,
          };
        })()
      : null;
    return {
      phase: G.phase,
      round: G.round,
      now,
      goAt: G.goAt,
      startedAt: G.startedAt,
      role: mine ? 'player' : 'spectator',
      me,
      players,
      items: Object.values(G.items).map((it) => [it.id, it.e, it.k, it.w, it.o, it.x, it.y]),
      specials: G.specials,
      obstacles: G.obstacles,
      yoinkUntil: G.yoinkUntil,
      yoinkBy: G.yoinkBy,
      results: G.results,
      reason: G.reason,
      events: G.events,
      cfg: { fuseMs: config.bombFuseMs, yoinkMs: config.yoinkMs },
    };
  },
};
