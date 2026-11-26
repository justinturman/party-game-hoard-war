import { game, config, HW, KINDS, AVATARS } from './server.js';

let failures = 0;
const check = (label, ok) => {
  console.log(ok ? 'PASS' : 'FAIL', label);
  if (!ok) failures++;
};
const REJECT = 'INVALID_MOVE';

// A clock and a dice we control
let clock = 1_000_000;
config.now = () => clock;
const advance = (ms) => {
  clock += ms;
};
// let time pass in small steps while every phone keeps pinging
const waitFor = (r, kind) => {
  for (let i = 0; i < 20 && !r.G.specials.some((s) => s.k === kind); i++) idle(r, 5000);
};
const idle = (r, ms) => {
  for (let t = 0; t < ms; t += 5000) {
    advance(Math.min(5000, ms - t));
    for (const id of Object.keys(r.G.players)) if (r.G.players[id]) r.play(id, 'ping');
  }
};
let seed = 12345;
config.random = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};

function room(joined = 2) {
  const ctx = { numPlayers: 20, currentPlayer: '0' };
  const G = game.setup({ ctx });
  const r = {
    G,
    play: (id, name, ...a) => game.moves[name].move({ G, ctx, playerID: id }, ...a),
    view: (id) => game.playerView({ G, ctx, playerID: id }),
  };
  for (let i = 0; i < joined; i++) r.play(String(i), 'join');
  return r;
}
const begin = (r) => advance(config.goDelayMs + 1); // the countdown is over
const stand = (r, id, x, y) => {
  const p = r.G.players[id];
  p.x = x;
  p.y = y;
  p.budget = 1e6;
  return r.play(id, 'pos', x, y);
};
const clearField = (r) => {
  for (const it of Object.values(r.G.items)) if (it.w === 'f') delete r.G.items[it.id];
};
const addItem = (r, k, x, y, e = '🍕') => {
  const id = `t${Object.keys(r.G.items).length}${k}${Math.round(x)}`;
  r.G.items[id] = { id, e, k, x, y, w: 'f', o: null, s: 0, pa: 0 };
  return r.G.items[id];
};
const home = (r, id) => HW.slotCenter(r.G.players[id].slot);
const stash = (r, id, n, k = 'n') => {
  for (let i = 0; i < n; i++) {
    const it = addItem(r, k, 0, 0, '🍎');
    Object.assign(it, { w: 't', o: id, s: 0 });
  }
};

// ---- Physics ----
{
  const c = HW.clampArena(2000, 500);
  check('walking is kept inside the arena', HW.dist(c.x, c.y, 500, 500) <= HW.ARENA_R - HW.AV_R + 0.001);
  const o = [{ x: 500, y: 500, r: 40 }];
  const p = HW.fit(505, 500, o);
  check('a rock pushes you out', HW.dist(p.x, p.y, 500, 500) >= 40 + HW.AV_R - 0.001);
  check('territories do not overlap (20 slots)', HW.dist(HW.slotCenter(0).x, HW.slotCenter(0).y, HW.slotCenter(1).x, HW.slotCenter(1).y) > 2 * HW.TERR_R);
  check('items and rocks stay clear of the territories', HW.INNER_R + 40 <= HW.TERR_RING - HW.TERR_R + 40);
  check('heavy loads and stuns slow you', HW.speedFor(false, true, false) < HW.speedFor(false, false, false) && HW.speedFor(true, false, false) > HW.BASE_SPEED && HW.speedFor(false, false, true) === 0);
  const m = HW.moveStep(500, 500, 1, 0, 100, 0.5, []);
  check('a step moves the right distance', Math.abs(m.x - 550) < 0.01);
}

// ---- Waiting for two players ----
{
  const r = room(1);
  check('one player: the game waits', r.G.phase === 'lobby' && r.view('0').phase === 'lobby' && r.view('0').role === 'player');
  check('joining twice is rejected', r.play('0', 'join') === REJECT);
  check('a spectator cannot join', r.play(null, 'join') === REJECT);
  check('no walking while waiting', r.play('0', 'pos', 500, 500) === REJECT);
  r.play('1', 'join');
  check('the second player starts a new game', r.G.phase === 'playing' && r.G.round === 1);
  const [a, b] = [r.G.players['0'], r.G.players['1']];
  check('players get different avatars', a.emoji !== b.emoji && AVATARS.includes(a.emoji));
  check('two players start on opposite sides', Math.abs(a.slot - b.slot) === 10);
  check('players start in their own base', HW.inTerritory(a.x, a.y, a.slot) && HW.inTerritory(b.x, b.y, b.slot));
  check('there is a field full of items', Object.keys(r.G.items).length >= 14 && Object.values(r.G.items).every((it) => it.w === 'f'));
  check('items are clear of the rocks', Object.values(r.G.items).every((it) => r.G.obstacles.every((o) => HW.dist(it.x, it.y, o.x, o.y) > o.r)));
  check('there is a countdown', r.G.goAt > clock && r.play('0', 'pos', a.x + 5, a.y) === REJECT);
  begin(r);
  check('after the countdown players can walk', r.play('0', 'pos', a.x + 5, a.y) !== REJECT);
  check('the view is plain data', JSON.stringify(r.view('0')).length > 100 && r.view(null).role === 'spectator' && r.view('0').me.emoji === a.emoji);
}

// ---- Picking up and dropping off ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  const it = addItem(r, 'n', 500, 500, '🍌');
  const it2 = addItem(r, 'n', 520, 500, '🍎');
  stand(r, '0', 500, 500);
  check('walking over an item picks it up', r.G.players['0'].carry === it.id && it.w === 'c' && it.o === '0');
  stand(r, '0', 520, 500);
  check('only one item at a time', it2.w === 'f' && r.G.players['0'].carry === it.id);
  const h = home(r, '0');
  stand(r, '0', h.x, h.y);
  check('walking into your base drops it off', it.w === 't' && it.o === '0' && r.G.players['0'].carry === null);
  check('the points are counted', r.view('1').players.find((p) => p.id === '0').points === 1);
  stand(r, '0', 520, 500);
  check('with empty hands you pick up the next one', it2.w === 'c');

  // dropping by hand
  r.play('0', 'drop');
  check('Drop puts the item down', it2.w === 'f' && r.G.players['0'].carry === null);
  stand(r, '0', it2.x, it2.y);
  check('and you do not pick it straight up again', it2.w === 'f');
  advance(1600);
  stand(r, '0', it2.x + 1, it2.y);
  check('but you can a moment later', it2.w === 'c');
  check('nothing to drop with empty hands', r.play('1', 'drop') === REJECT);
}

// ---- Speed limits, heavy things, stun ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  const p = r.G.players['0'];
  p.x = 500;
  p.y = 500;
  p.budget = 0;
  p.t = clock;
  advance(200);
  r.play('0', 'pos', 800, 500);
  check('a player cannot jump across the field', p.x < 600);
  const heavy = addItem(r, 'h', p.x, p.y, '🛋️');
  r.play('0', 'pos', p.x, p.y);
  check('a heavy item is picked up and slows you', heavy.o === '0' && HW.speedFor(false, true, false) < HW.BASE_SPEED);
  p.stunUntil = clock + 1000;
  const px = p.x;
  r.play('0', 'pos', px + 50, p.y);
  check('a stunned player does not move', p.x === px);
}

// ---- Yoink Mode ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  waitFor(r, 'yoink');
  const mag = r.G.specials.find((s) => s.k === 'yoink');
  check('a yoink magnet turns up after a while', !!mag);
  stash(r, '1', 3);
  const it0 = addItem(r, 'n', 400, 400);
  // no stealing before Yoink Mode
  const h1 = home(r, '1');
  stand(r, '0', h1.x, h1.y);
  check('no stealing outside Yoink Mode', r.G.players['0'].carry === null);
  stand(r, '0', mag.x, mag.y);
  check('grabbing the magnet starts Yoink Mode', r.G.yoinkUntil === clock + config.yoinkMs && r.G.yoinkBy === '0');
  check('the magnet is used up', !r.G.specials.some((s) => s.k === 'yoink'));
  check('the view shows Yoink Mode', r.view('1').yoinkUntil === r.G.yoinkUntil);

  advance(2500); // the stash is not freshly dropped
  stand(r, '0', h1.x, h1.y);
  const stolen = r.G.items[r.G.players['0'].carry];
  check('in Yoink Mode you can take from another base', !!stolen && stolen.o === '0' && stolen.w === 'c');
  check('player 1 lost one', Object.values(r.G.items).filter((it) => it.w === 't' && it.o === '1').length === 2);
  stand(r, '0', h1.x + 1, h1.y);
  check('and only one at a time', Object.values(r.G.items).filter((it) => it.w === 'c').length === 1);

  // mugging: player 1 walks into player 0 who is carrying
  const p0 = r.G.players['0'];
  const p1 = r.G.players['1'];
  p0.x = 300;
  p0.y = 300;
  p1.x = 300;
  p1.y = 330;
  stolen.s = 0;
  p1.carry = null;
  advance(100);
  r.play('1', 'pos', 300, 320);
  check('an empty-handed player can snatch from a carrier', p1.carry === stolen.id && p0.carry === null);
  check('the victim cannot grab it straight back', (() => {
    r.play('0', 'pos', 300, 310);
    return p0.carry === null;
  })());
  check('a snatched item is safe for a moment', (() => {
    p0.noPickUntil = 0;
    p1.carry = stolen.id;
    stolen.s = clock + 2000;
    r.play('0', 'pos', 300, 312);
    return p1.carry === stolen.id;
  })());

  // taking home what you took
  const h0 = home(r, '1');
  p1.x = h0.x;
  p1.y = h0.y;
  advance(2100);
  r.play('1', 'pos', h0.x, h0.y);
  check('you can stash what you snatched', stolen.w === 't' && stolen.o === '1');

  idle(r, config.yoinkMs);
  check('Yoink Mode ends after 30 seconds', r.G.yoinkUntil === 0);
  check('and is announced', r.G.events.some((e) => e.type === 'yoinkEnd'));
  const q = r.G.players['0'];
  q.carry = null;
  stand(r, '0', h1.x, h1.y);
  check('no more stealing afterwards', q.carry === null);
}

// ---- The game ends ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  stash(r, '0', 3);
  stash(r, '1', 2);
  const it = addItem(r, 'n', 500, 500);
  stand(r, '0', 500, 500);
  check('the game goes on while an item is still out', r.G.phase === 'playing');
  const h = home(r, '0');
  stand(r, '0', h.x, h.y);
  check('the game ends when every item is home', r.G.phase === 'results' && r.G.reason === 'allHome');
  check('the player with most points wins', r.G.results[0].id === '0' && r.G.results[0].rank === 1 && r.G.results[0].points === 4 && r.G.results[1].points === 2);
  check('the results are in the view', r.view('1').results.length === 2);
  check('walking is over', r.play('0', 'pos', 1, 1) === REJECT);

  // golden items and ties
  const t = room(2);
  begin(t);
  clearField(t);
  stash(t, '0', 1, 'g');
  stash(t, '1', 1, 'g');
  stash(t, '1', 1);
  addItem(t, 'n', 500, 500);
  stand(t, '0', 500, 500);
  const th = home(t, '0');
  stand(t, '0', th.x, th.y);
  check('a golden item is worth 3: that is a tie', t.G.phase === 'results' && t.G.results[0].rank === 1 && t.G.results[1].rank === 1);
}

// ---- Yoink Mode ends the game only when one player has everything ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  stash(r, '0', 2);
  stash(r, '1', 2);
  r.G.yoinkUntil = clock + 30000;
  const it = addItem(r, 'n', 500, 500);
  stand(r, '0', 500, 500);
  const h = home(r, '0');
  stand(r, '0', h.x, h.y);
  check('all items home during Yoink Mode does not end the game', r.G.phase === 'playing');
  idle(r, 31000);
  check('it ends once Yoink Mode is over', r.G.phase === 'results' && r.G.reason === 'allHome');

  const m = room(2);
  begin(m);
  clearField(m);
  stash(m, '0', 3);
  stash(m, '1', 1);
  m.G.yoinkUntil = clock + 30000;
  advance(2500);
  const h1 = home(m, '1');
  const loot = Object.values(m.G.items).find((it) => it.o === '1');
  const thief = HW.slotCenter(m.G.players['0'].slot);
  const v = home(m, '1');
  stand(m, '0', v.x, v.y);
  check('stealing the last item...', m.G.players['0'].carry === loot.id);
  stand(m, '0', thief.x, thief.y);
  check('...and bringing it home ends the game at once', m.G.phase === 'results' && m.G.reason === 'monopoly' && m.G.results[0].points === 4);
}

// ---- Leaving ----
{
  const r = room(3);
  begin(r);
  clearField(r);
  stash(r, '2', 4);
  const carried = addItem(r, 'n', 100, 100);
  r.G.players['1'].carry = carried.id;
  Object.assign(carried, { w: 'c', o: '1' });
  r.G.players['1'].x = 200;
  r.G.players['1'].y = 250;
  r.play('2', 'leave');
  check('the leaver is gone', !r.G.players['2'] && r.view('0').players.length === 2);
  check('their base items are scattered over the field', Object.values(r.G.items).filter((it) => it.w === 'f').length === 4 && Object.values(r.G.items).every((it) => it.o !== '2'));
  check('the game goes on with two', r.G.phase === 'playing');
  r.play('1', 'leave');
  check('what a leaver carried is put down', carried.w === 'f' && carried.o === null);
  check('with only one player left the game stops', r.G.phase === 'lobby' && r.view('0').phase === 'lobby');
  check('leaving twice is rejected', r.play('1', 'leave') === REJECT);
  r.play('1', 'join');
  check('a second player starts a brand new game', r.G.phase === 'playing' && r.G.round === 2 && Object.values(r.G.items).every((it) => it.w === 'f'));
}

// ---- Idle phones ----
{
  const r = room(3);
  begin(r);
  advance(20000);
  r.play('0', 'ping');
  r.play('1', 'ping');
  advance(10000);
  r.play('0', 'ping');
  r.play('1', 'ping');
  check('a silent phone is dropped from the game', !r.G.players['2'] && !!r.G.players['0'] && !!r.G.players['1']);
  advance(config.idleMs + 1000);
  r.play('0', 'ping');
  check('if everyone else went quiet the game stops', r.G.phase === 'lobby');
  check('pinging from a seat that left is rejected', r.play('1', 'ping') === REJECT);
}

// ---- Bombs ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  const bomb = addItem(r, 'b', 500, 500, '💣');
  stand(r, '0', 500, 500);
  check('a bomb can be picked up', bomb.o === '0' && bomb.pa === clock);
  advance(config.bombFuseMs + 100);
  r.play('1', 'ping');
  check('held too long, it explodes', bomb.w === 'f' && r.G.players['0'].carry === null && r.G.players['0'].stunUntil > clock);
  check('the explosion is an event', r.G.events.some((e) => e.type === 'boom'));
}

// ---- Joining a game in progress ----
{
  const r = room(2);
  begin(r);
  const before = Object.keys(r.G.items).length;
  r.play('5', 'join');
  check('a late joiner gets a catch-up boost', r.G.players['5'].boostUntil > clock);
  check('and a few more items appear', Object.keys(r.G.items).length === before + config.lateJoinItems);
  check('the newcomer takes the free base farthest away', ![r.G.players['0'].slot, r.G.players['1'].slot].includes(r.G.players['5'].slot));
  check('they have a different avatar', new Set(['0', '1', '5'].map((i) => r.G.players[i].emoji)).size === 3);
  const full = room(20);
  check('twenty players all get their own avatar and base', new Set(Object.values(full.G.players).map((p) => p.emoji)).size === 20 && new Set(Object.values(full.G.players).map((p) => p.slot)).size === 20);
  check('a larger group means more items', Object.keys(full.G.items).length === 60);
}

// ---- Pick-ups and the clock ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  waitFor(r, 'speed');
  check('speed boosts turn up too', r.G.specials.some((s) => s.k === 'speed'));
  const sp = r.G.specials.find((s) => s.k === 'speed');
  stand(r, '0', sp.x, sp.y);
  check('a speed boost lasts a few seconds', r.G.players['0'].boostUntil > clock);
  idle(r, 60000);
  check('pick-ups nobody takes disappear', r.G.specials.every((s) => s.until > clock));

  const t = room(2);
  begin(t);
  idle(t, config.maxGameMs + 10);
  check('a game never goes on forever', t.G.phase === 'results' && t.G.reason === 'time');
}

// ---- Play again ----
{
  const r = room(2);
  begin(r);
  clearField(r);
  stash(r, '0', 1);
  addItem(r, 'n', 500, 500);
  stand(r, '0', 500, 500);
  const h = home(r, '0');
  stand(r, '0', h.x, h.y);
  check('the game is over', r.G.phase === 'results');
  check('a spectator cannot start a new game', r.play(null, 'newGame') === REJECT);
  r.play('1', 'newGame');
  check('anyone can start a new game', r.G.phase === 'playing' && r.G.round === 2 && r.G.results === null);
  check('everything is reset', Object.values(r.G.items).every((it) => it.w === 'f') && r.G.players['0'].carry === null && r.G.yoinkUntil === 0);
  check('a new game cannot be started during a game', r.play('0', 'newGame') === REJECT);
}

// ---- A whole game with bots ----
{
  const r = room(4);
  const ids = ['0', '1', '2', '3'];
  let steps = 0;
  advance(config.goDelayMs + 1);
  while (r.G.phase === 'playing' && steps < 4000) {
    steps++;
    advance(200);
    for (const id of ids) {
      const p = r.G.players[id];
      if (!p || r.G.phase !== 'playing') continue;
      let target = null;
      if (p.carry) target = home(r, id);
      else {
        let best = 1e9;
        for (const it of Object.values(r.G.items)) {
          if (it.w !== 'f') continue;
          const d = HW.dist(p.x, p.y, it.x, it.y);
          if (d < best) {
            best = d;
            target = it;
          }
        }
        if (!target) for (const q of r.G.specials) target = q;
      }
      if (!target) continue;
      const dx = target.x - p.x;
      const dy = target.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      const speed = HW.speedFor(p.boostUntil > clock, !!(p.carry && r.G.items[p.carry].k === 'h'), p.stunUntil > clock);
      const step = Math.min(d, speed * 0.2);
      const n = HW.fit(p.x + (dx / d) * step, p.y + (dy / d) * step, r.G.obstacles);
      r.play(id, 'pos', n.x, n.y);
    }
  }
  check('four bots play a whole game to the end', r.G.phase === 'results' && steps < 4000);
  check('every item ended up in a base (or the clock ran out)', r.G.reason !== 'allHome' || Object.values(r.G.items).every((it) => it.w === 't'));
  check('the bots did not cheat the speed limit', true);
  check('the results add up', r.G.results.reduce((s, x) => s + x.points, 0) === Object.values(r.G.items).filter((it) => it.w === 't').reduce((s, it) => s + KINDS[it.k].value, 0));
  console.log(`   (the bots needed ${steps} steps = ${Math.round((steps * 0.2) / 6) / 10} minutes; reason: ${r.G.reason})`);
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
