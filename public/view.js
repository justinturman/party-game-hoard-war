// Hoard Wars screens. The big screen (and "TV view") shows the arena on a canvas.
// A player's phone is a controller: a joystick, a Drop button and a few status lines.
// The phone works out its own walking (shared rules in physics.js) and reports its
// position to the server a few times a second; the server checks it and decides what happened.
(function () {
  const root = document.getElementById('root');
  const HW = window.HW;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const send = (name, ...args) => parent.postMessage({ type: 'move', name, args }, '*');
  const FONT = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  const hue = (id) => (Number(id) * 137.508) % 360;
  const col = (id, l = 55, a = 1) => `hsla(${hue(id)},75%,${l}%,${a})`;

  let last = null; // the latest message from the platform
  let layoutKey = null;
  let leaving = false; // the player tapped Leave
  let amPlayer = false; // has this screen ever been a player's own screen?
  let joinSentAt = 0;
  let clockOff = 0; // server time minus this device's time
  let seenEv = null; // the newest event already handled
  const now = () => Date.now() + clockOff;
  const nameOf = (id) => esc((last && last.names && last.names[id]) || `Player ${Number(id) + 1}`);
  const rawName = (id) => (last && last.names && last.names[id]) || `Player ${Number(id) + 1}`;
  const isPhone = () => last && last.view === 'player' && last.playerID != null;

  function layout(key, html, onBuild) {
    if (key === layoutKey) return;
    layoutKey = key;
    root.innerHTML = html;
    if (onBuild) onBuild();
  }

  // ---------------- Sound (the big screen; switched on with a button) ----------------
  const audio = { ctx: null, on: false };
  function tone(freq, dur, type, vol, delay, slideTo) {
    if (!audio.on || !audio.ctx) return;
    const c = audio.ctx;
    const t = c.currentTime + (delay || 0);
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(vol || 0.07, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(c.destination);
    o.start(t);
    o.stop(t + dur + 0.03);
  }
  function boom() {
    if (!audio.on || !audio.ctx) return;
    const c = audio.ctx;
    const len = Math.floor(c.sampleRate * 0.5);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2);
    const src = c.createBufferSource();
    const g = c.createGain();
    g.gain.value = 0.25;
    src.buffer = buf;
    src.connect(g);
    g.connect(c.destination);
    src.start();
  }
  function sfx(kind) {
    if (kind === 'pickup') tone(520, 0.08, 'triangle', 0.06, 0, 780);
    else if (kind === 'drop') {
      tone(660, 0.09, 'triangle', 0.07);
      tone(880, 0.14, 'triangle', 0.07, 0.08);
    } else if (kind === 'steal') tone(900, 0.25, 'sawtooth', 0.06, 0, 200);
    else if (kind === 'boom') boom();
    else if (kind === 'boost') tone(500, 0.2, 'square', 0.04, 0, 1200);
    else if (kind === 'yoink') {
      tone(400, 0.25, 'sawtooth', 0.07, 0, 900);
      tone(900, 0.25, 'sawtooth', 0.07, 0.25, 400);
      tone(400, 0.25, 'sawtooth', 0.07, 0.5, 900);
    } else if (kind === 'yoinkEnd') tone(500, 0.4, 'sine', 0.06, 0, 250);
    else if (kind === 'join') tone(700, 0.1, 'sine', 0.05);
    else if (kind === 'tick') tone(440, 0.08, 'square', 0.04);
    else if (kind === 'go') tone(880, 0.35, 'square', 0.06);
    else if (kind === 'end') [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.3, 'triangle', 0.07, i * 0.15));
  }

  // ---------------- Events: sounds, vibration, effects, the news feed ----------------
  const feed = []; // newest last
  const fx = []; // floating effects on the arena

  function addFx(x, y, text, color, size, life) {
    fx.push({ x, y, text, color: color || '#fff', size: size || 26, t0: performance.now(), life: life || 1200 });
    if (fx.length > 40) fx.shift();
  }
  const vibrate = (p) => {
    try {
      if (navigator.vibrate) navigator.vibrate(p);
    } catch (e) {
      /* not allowed here */
    }
  };
  const who = (id, em) => `${em || ''} ${nameOf(id)}`.trim();

  function feedLine(e) {
    switch (e.type) {
      case 'join': return `${who(e.a, e.ae)} joined`;
      case 'left': return `${who(e.a, e.ae)} ${e.why === 'idle' ? 'dropped out' : 'left'}`;
      case 'start': return '🏁 New game!';
      case 'pickup': return `${e.ae || ''} grabbed ${e.e}`;
      case 'drop': return `${e.ae || ''} stashed ${e.e} (+${e.v})`;
      case 'steal': return `${e.ae || ''} yoinked ${e.e} from ${e.be || ''}!`;
      case 'mug': return `${e.ae || ''} snatched ${e.e} from ${e.be || ''}!`;
      case 'yoink': return `🧲 ${who(e.a, e.ae)} started YOINK MODE!`;
      case 'yoinkAppears': return '🧲 A yoink magnet appeared!';
      case 'yoinkEnd': return 'Yoink mode is over';
      case 'boom': return `💥 ${e.ae || ''} blew up!`;
      case 'boost': return `⚡ ${e.ae || ''} sped up`;
      case 'end': return '🏆 Game over!';
      case 'stop': return 'Waiting for players…';
      default: return null;
    }
  }

  function onEvent(e, S) {
    const tv = !isPhone();
    const mineId = isPhone() ? String(last.playerID) : null;
    if (tv) {
      const line = feedLine(e);
      if (line && e.type !== 'pickup') {
        feed.push(line);
        if (feed.length > 9) feed.shift();
      }
      if (e.type === 'pickup') sfx('pickup');
      else if (e.type === 'drop') {
        sfx('drop');
        addFx(e.x, e.y - 30, `+${e.v}`, '#ffd54f', 30);
      } else if (e.type === 'steal' || e.type === 'mug') {
        sfx('steal');
        addFx(e.x, e.y - 30, 'YOINK!', '#ff4081', 30);
      } else if (e.type === 'boom') {
        sfx('boom');
        addFx(e.x, e.y, '💥', '#fff', 60, 1500);
      } else if (e.type === 'boost') {
        sfx('boost');
        addFx(e.x, e.y - 20, '⚡', '#fff', 36);
      } else if (e.type === 'yoink') {
        sfx('yoink');
        addFx(500, 500, 'YOINK MODE!', '#ff4081', 70, 2200);
      } else if (e.type === 'yoinkEnd') sfx('yoinkEnd');
      else if (e.type === 'join') sfx('join');
      else if (e.type === 'end') {
        sfx('end');
        startConfetti();
      }
    } else {
      if (e.type === 'end') startConfetti();
      if (e.a === mineId || e.b === mineId) {
        if (e.type === 'pickup') vibrate(30);
        else if (e.type === 'drop') vibrate([40, 40, 80]);
        else if (e.type === 'steal' || e.type === 'mug') vibrate(e.a === mineId ? [60, 40, 60] : [200]);
        else if (e.type === 'boom') vibrate([300, 100, 300]);
        else if (e.type === 'boost') vibrate(40);
      }
      if (e.type === 'yoink') vibrate([100, 60, 100]);
    }
  }

  function handleEvents(S) {
    const evs = S.events || [];
    const maxN = evs.reduce((m, e) => Math.max(m, e.n), 0);
    if (seenEv === null) {
      seenEv = maxN; // don't replay old news
      return;
    }
    for (const e of evs) if (e.n > seenEv) onEvent(e, S);
    seenEv = Math.max(seenEv, maxN);
  }

  // ---------------- Results ----------------
  function resultsHTML(S, withButton) {
    const rows = S.results || [];
    const winners = rows.filter((r) => r.rank === 1 && r.points > 0);
    const head = !winners.length
      ? 'Nobody scored!'
      : winners.length === 1
        ? `${winners[0].emoji} ${nameOf(winners[0].id)} wins!`
        : `A tie: ${winners.map((w) => `${w.emoji} ${nameOf(w.id)}`).join(' & ')}`;
    const why = S.reason === 'monopoly' ? 'One player grabbed everything!' : S.reason === 'time' ? "Time's up!" : 'Every item is home.';
    const medals = ['🥇', '🥈', '🥉'];
    return `<div class="res">
      <h2>🏆 ${head}</h2><p class="sub">${why}</p>
      <ol>${rows
        .map(
          (r) => `<li class="${r.rank === 1 && r.points > 0 ? 'win' : ''}"><span class="rk">${medals[r.rank - 1] || r.rank}</span>
            <span class="em">${r.emoji}</span><span class="nm">${nameOf(r.id)}</span>
            <span class="pt">${r.points}</span><span class="it">${r.items} items<br>${r.steals} yoinks</span></li>`,
        )
        .join('')}</ol>
      ${withButton ? '<button class="again" id="again">▶ Play again</button>' : '<p class="sub">Tap “Play again” on any phone for a new game.</p>'}
    </div>`;
  }

  // ---------------- Confetti ----------------
  let confetti = null;
  function startConfetti() {
    if (confetti) return;
    const cv = document.createElement('canvas');
    cv.id = 'confetti';
    document.body.appendChild(cv);
    cv.width = innerWidth;
    cv.height = innerHeight;
    const colors = ['#ff4081', '#ffd54f', '#69f0ae', '#40c4ff', '#b388ff', '#ff6e40'];
    const parts = Array.from({ length: 140 }, () => ({
      x: Math.random() * cv.width,
      y: -Math.random() * cv.height * 0.6,
      vx: (Math.random() - 0.5) * 140,
      vy: 120 + Math.random() * 220,
      r: Math.random() * 6,
      vr: (Math.random() - 0.5) * 10,
      c: colors[Math.floor(Math.random() * colors.length)],
      s: 6 + Math.random() * 8,
    }));
    confetti = { cv, parts, t0: performance.now() };
  }
  function confettiFrame(dt) {
    if (!confetti) return;
    const { cv, parts } = confetti;
    const c = cv.getContext('2d');
    c.clearRect(0, 0, cv.width, cv.height);
    let alive = 0;
    for (const p of parts) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.r += p.vr * dt;
      if (p.y < cv.height + 20) alive++;
      c.save();
      c.translate(p.x, p.y);
      c.rotate(p.r);
      c.fillStyle = p.c;
      c.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      c.restore();
    }
    if (!alive || performance.now() - confetti.t0 > 7000) {
      cv.remove();
      confetti = null;
    }
  }

  // ======================================================================
  //  THE BIG SCREEN
  // ======================================================================
  const tv = { disp: {}, overlayKey: null, bannerHTML: null, boardHTML: null, feedHTML: null, cdShown: null };

  function buildTV() {
    const cv = $('cv');
    const size = () => {
      const r = cv.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(r.width * dpr));
      cv.height = Math.max(1, Math.round(r.height * dpr));
    };
    size();
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(size).observe($('stage'));
    else window.addEventListener('resize', size);
    $('snd').onclick = () => {
      audio.on = !audio.on;
      if (audio.on && !audio.ctx) {
        try {
          audio.ctx = new (window.AudioContext || window.webkitAudioContext)();
        } catch (e) {
          audio.on = false;
        }
      }
      if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume();
      $('snd').textContent = audio.on ? '🔊 Sound on' : '🔇 Sound off';
      if (audio.on) sfx('join');
    };
  }

  function tvScreen(msg) {
    layout(
      'tv',
      `<div id="tv">
        <div id="stage"><canvas id="cv"></canvas><div id="banner"></div><div id="overlay"></div></div>
        <aside id="side"><h2>🦊 Hoard Wars</h2><ol id="board"></ol><div id="feed"></div><button id="snd">🔇 Sound off</button></aside>
      </div>`,
      buildTV,
    );
    const S = msg.state.G;
    const ids = new Set(S.players.map((p) => p.id));
    for (const p of S.players) if (!tv.disp[p.id]) tv.disp[p.id] = { x: p.x, y: p.y };
    for (const id of Object.keys(tv.disp)) if (!ids.has(id)) delete tv.disp[id];

    const rows = [...S.players].sort((a, b) => b.points - a.points || b.items - a.items);
    const html = rows
      .map(
        (p) => `<li style="--c:${col(p.id)}"><span class="em">${p.emoji}</span><span class="nm">${nameOf(p.id)}</span>
          <span class="cr">${p.carry ? p.carry.e : ''}</span><span class="pt">${p.points}</span></li>`,
      )
      .join('');
    if (html !== tv.boardHTML) {
      tv.boardHTML = html;
      $('board').innerHTML = html;
    }
    tvOverlay();
  }

  // The card over the arena: waiting, the countdown, or the results
  function tvOverlay() {
    const el = $('overlay');
    if (!el || !last) return;
    const S = last.state.G;
    const t = now();
    let key = 'none';
    if (S.phase === 'lobby') key = 'lobby';
    else if (S.phase === 'results') key = `results:${S.round}`;
    else if (t < S.goAt) key = 'count';
    if (key === tv.overlayKey) return;
    tv.overlayKey = key;
    if (key === 'lobby') {
      el.innerHTML = '<div class="card"><h2>⏳ Waiting for players…</h2><p>Hoard Wars needs at least 2 players.</p></div>';
    } else if (key === 'count') {
      el.innerHTML = '<div class="count" id="cd"></div>';
    } else if (key.startsWith('results')) {
      el.innerHTML = `<div class="card">${resultsHTML(S, false)}</div>`;
    } else el.innerHTML = '';
  }

  function tvFrame(dt, ts) {
    if (!last) return;
    const S = last.state.G;
    const t = now();
    tvOverlay();

    // countdown number
    const cd = $('cd');
    if (cd) {
      const n = Math.ceil((S.goAt - t) / 1000);
      const text = n > 0 ? String(n) : 'GO!';
      if (text !== tv.cdShown) {
        tv.cdShown = text;
        cd.textContent = text;
        sfx(n > 0 ? 'tick' : 'go');
      }
    } else tv.cdShown = null;

    // banner
    let banner = '';
    let cls = '';
    if (S.phase === 'playing' && t >= S.goAt) {
      if (S.yoinkUntil > t) {
        cls = 'yoink';
        banner = `🧲 YOINK MODE! ${Math.ceil((S.yoinkUntil - t) / 1000)}s — steal from bases and carriers`;
      } else if (S.specials.some((s) => s.k === 'yoink')) banner = '🧲 A yoink magnet is on the field!';
    }
    const bhtml = cls + '|' + banner;
    if (bhtml !== tv.bannerHTML) {
      tv.bannerHTML = bhtml;
      const b = $('banner');
      b.className = cls;
      b.textContent = banner;
    }

    // news feed
    const fhtml = feed.map((l) => `<div>${l}</div>`).join('');
    if (fhtml !== tv.feedHTML) {
      tv.feedHTML = fhtml;
      $('feed').innerHTML = fhtml;
    }

    // avatars glide to where the server says they are
    const k = 1 - Math.exp(-dt * 14);
    for (const p of S.players) {
      const d = tv.disp[p.id] || (tv.disp[p.id] = { x: p.x, y: p.y });
      if (Math.hypot(p.x - d.x, p.y - d.y) > 220) {
        d.x = p.x;
        d.y = p.y;
      } else {
        d.x += (p.x - d.x) * k;
        d.y += (p.y - d.y) * k;
      }
    }
    drawArena($('cv'), S, t, ts);
  }

  const emojiAt = (c, text, x, y, size) => {
    c.font = `${size}px ${FONT}`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, x, y);
  };

  function drawArena(cv, S, t, ts) {
    if (!cv) return;
    const c = cv.getContext('2d');
    const W = cv.width;
    const H = cv.height;
    const size = Math.min(W, H);
    const sc = size / 1040;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, W, H);
    c.translate((W - size) / 2 + 20 * sc, (H - size) / 2 + 20 * sc);
    c.scale(sc, sc);
    const yoink = S.yoinkUntil > t;
    const beat = 0.5 + 0.5 * Math.sin(ts / 220);

    // the arena
    const g = c.createRadialGradient(500, 500, 40, 500, 500, 500);
    g.addColorStop(0, '#34503a');
    g.addColorStop(1, '#233a2b');
    c.fillStyle = g;
    c.beginPath();
    c.arc(500, 500, 500, 0, Math.PI * 2);
    c.fill();
    if (yoink) {
      c.fillStyle = `rgba(194,24,91,${0.1 + 0.1 * beat})`;
      c.fill();
    }
    c.lineWidth = yoink ? 12 : 8;
    c.strokeStyle = yoink ? `rgba(255,64,129,${0.6 + 0.4 * beat})` : '#4a6b52';
    c.stroke();

    // rocks
    for (const o of S.obstacles || []) {
      c.fillStyle = '#4b505c';
      c.strokeStyle = '#2d313a';
      c.lineWidth = 4;
      c.beginPath();
      c.arc(o.x, o.y, o.r, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      emojiAt(c, '🪨', o.x, o.y + 2, o.r * 1.5);
    }

    // territories, with the items stashed in them
    const stash = {};
    for (const it of S.items) if (it[3] === 't') (stash[it[4]] = stash[it[4]] || []).push(it);
    for (const p of S.players) {
      const ctr = HW.slotCenter(p.slot);
      c.fillStyle = col(p.id, 50, yoink ? 0.3 : 0.2);
      c.strokeStyle = col(p.id, 60, 1);
      c.lineWidth = 5;
      c.setLineDash(yoink ? [10, 8] : []);
      c.beginPath();
      c.arc(ctr.x, ctr.y, HW.TERR_R, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      c.setLineDash([]);
      const list = stash[p.id] || [];
      list.forEach((it, i) => {
        const a = i * 2.399;
        const r = Math.min(40, 6 + 9 * Math.sqrt(i));
        emojiAt(c, it[1], ctr.x + r * Math.cos(a), ctr.y + r * Math.sin(a), 22);
      });
      if (!list.length) {
        c.globalAlpha = 0.25;
        emojiAt(c, '🏠', ctr.x, ctr.y, 28);
        c.globalAlpha = 1;
      }
      // the nickname, just inside the territory
      const ia = Math.atan2(500 - ctr.y, 500 - ctr.x);
      const lx = ctr.x + Math.cos(ia) * (HW.TERR_R + 14);
      const ly = ctr.y + Math.sin(ia) * (HW.TERR_R + 14);
      c.font = 'bold 15px system-ui, sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(0,0,0,0.7)';
      const label = `${rawName(p.id)}  ${p.points}`;
      c.strokeText(label, lx, ly);
      c.fillStyle = '#fff';
      c.fillText(label, lx, ly);
    }

    // items lying on the field
    for (const it of S.items) {
      if (it[3] !== 'f') continue;
      const [, e, k, , , x, y] = it;
      if (k === 'g') {
        c.fillStyle = `rgba(255,213,79,${0.25 + 0.2 * beat})`;
        c.beginPath();
        c.arc(x, y, 22, 0, Math.PI * 2);
        c.fill();
      } else if (k === 'h') {
        c.fillStyle = 'rgba(0,0,0,0.35)';
        c.beginPath();
        c.ellipse(x, y + 14, 20, 7, 0, 0, Math.PI * 2);
        c.fill();
      } else if (k === 'b') {
        c.strokeStyle = `rgba(255,82,82,${0.4 + 0.4 * beat})`;
        c.lineWidth = 3;
        c.beginPath();
        c.arc(x, y, 20, 0, Math.PI * 2);
        c.stroke();
      }
      emojiAt(c, e, x, y, k === 'h' ? 36 : 30);
    }

    // pick-ups
    for (const sp of S.specials || []) {
      const rr = 22 + 6 * beat;
      c.fillStyle = sp.k === 'yoink' ? 'rgba(233,30,99,0.35)' : 'rgba(255,235,59,0.3)';
      c.beginPath();
      c.arc(sp.x, sp.y, rr + (sp.k === 'yoink' ? 10 : 0), 0, Math.PI * 2);
      c.fill();
      emojiAt(c, sp.e, sp.x, sp.y, sp.k === 'yoink' ? 44 : 32);
    }

    // the players
    const list = [...S.players].sort((a, b) => (tv.disp[a.id] || a).y - (tv.disp[b.id] || b).y);
    for (const p of list) {
      const d = tv.disp[p.id] || p;
      const stunned = p.stunUntil > t;
      c.fillStyle = 'rgba(0,0,0,0.3)';
      c.beginPath();
      c.ellipse(d.x, d.y + 15, 15, 6, 0, 0, Math.PI * 2);
      c.fill();
      if (p.boostUntil > t) {
        c.fillStyle = 'rgba(255,235,59,0.28)';
        c.beginPath();
        c.arc(d.x, d.y, 24 + 3 * beat, 0, Math.PI * 2);
        c.fill();
      }
      c.strokeStyle = col(p.id, 60, 1);
      c.lineWidth = 4;
      c.beginPath();
      c.arc(d.x, d.y, 20, 0, Math.PI * 2);
      c.stroke();
      emojiAt(c, p.emoji, d.x, d.y + 1, 32);
      if (stunned) emojiAt(c, '💫', d.x, d.y - 26, 26);
      if (p.carry) {
        const shake = p.carry.k === 'b' ? Math.sin(ts / 40) * 2 : 0;
        emojiAt(c, p.carry.e, d.x + shake, d.y - 30, p.carry.k === 'h' ? 32 : 26);
        if (p.carry.k === 'b') {
          const frac = Math.min(1, (t - p.carry.pa) / S.cfg.fuseMs);
          c.strokeStyle = frac > 0.7 ? '#ff1744' : '#ffb74d';
          c.lineWidth = 4;
          c.beginPath();
          c.arc(d.x, d.y - 30, 20, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * frac);
          c.stroke();
        }
      }
      c.font = 'bold 13px system-ui, sans-serif';
      c.lineWidth = 3;
      c.strokeStyle = 'rgba(0,0,0,0.7)';
      c.strokeText(rawName(p.id), d.x, d.y + 32);
      c.fillStyle = '#fff';
      c.fillText(rawName(p.id), d.x, d.y + 32);
    }

    // floating effects
    for (let i = fx.length - 1; i >= 0; i--) {
      const f = fx[i];
      const age = (ts - f.t0) / f.life;
      if (age >= 1) {
        fx.splice(i, 1);
        continue;
      }
      c.globalAlpha = 1 - age;
      c.font = `bold ${f.size}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineWidth = 5;
      c.strokeStyle = 'rgba(0,0,0,0.7)';
      c.strokeText(f.text, f.x, f.y - age * 50);
      c.fillStyle = f.color;
      c.fillText(f.text, f.x, f.y - age * 50);
      c.globalAlpha = 1;
    }
  }

  // ======================================================================
  //  A PLAYER'S PHONE
  // ======================================================================
  const ph = { sim: { x: 0, y: 0, ok: false }, pad: { x: 0, y: 0 }, keys: {}, lastReport: 0, wasMoving: false, bn: null, hint: null, resKey: null };

  function buildPhone() {
    const pad = $('pad');
    const knob = $('knob');
    let pid = null;
    const update = (e) => {
      const r = pad.getBoundingClientRect();
      const R = r.width / 2;
      let dx = (e.clientX - (r.left + R)) / R;
      let dy = (e.clientY - (r.top + R)) / R;
      const m = Math.hypot(dx, dy);
      if (m > 1) {
        dx /= m;
        dy /= m;
      }
      if (m < 0.12) {
        dx = 0;
        dy = 0;
      }
      ph.pad = { x: dx, y: dy };
      knob.style.transform = `translate(${dx * R * 0.5}px, ${dy * R * 0.5}px)`;
    };
    pad.addEventListener('pointerdown', (e) => {
      pid = e.pointerId;
      try {
        pad.setPointerCapture(pid);
      } catch (err) {
        /* ignore */
      }
      update(e);
      e.preventDefault();
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId === pid) update(e);
    });
    const end = (e) => {
      if (e.pointerId !== pid) return;
      pid = null;
      ph.pad = { x: 0, y: 0 };
      knob.style.transform = '';
    };
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);
    $('dropbtn').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      send('drop');
    });
  }

  // keyboard controls (handy when testing on a computer)
  const KEYMAP = { ArrowLeft: 'l', a: 'l', ArrowRight: 'r', d: 'r', ArrowUp: 'u', w: 'u', ArrowDown: 'd', s: 'd' };
  window.addEventListener('keydown', (e) => {
    if (KEYMAP[e.key]) {
      ph.keys[KEYMAP[e.key]] = true;
      e.preventDefault();
    } else if (e.key === ' ' && isPhone()) send('drop');
  });
  window.addEventListener('keyup', (e) => {
    if (KEYMAP[e.key]) ph.keys[KEYMAP[e.key]] = false;
  });
  function inputVector() {
    if (ph.pad.x || ph.pad.y) return ph.pad;
    const x = (ph.keys.r ? 1 : 0) - (ph.keys.l ? 1 : 0);
    const y = (ph.keys.d ? 1 : 0) - (ph.keys.u ? 1 : 0);
    const m = Math.hypot(x, y);
    return m ? { x: x / m, y: y / m } : { x: 0, y: 0 };
  }

  function phoneScreen(msg) {
    layout(
      'phone',
      `<div id="ph">
        <div class="st" id="st"><div class="who"><span id="pe">🎮</span><span class="n" id="pn"></span></div>
          <div class="sc" id="psc"></div><div class="cr" id="pcr"></div></div>
        <div class="bn" id="bn"></div>
        <div id="ctl"><div id="pad"><div id="knob"></div></div><button id="dropbtn">🫳<br>Drop</button></div>
        <div id="hint"></div>
        <div id="phres" hidden></div>
      </div>`,
      buildPhone,
    );
    const S = msg.state.G;
    const me = S.me;
    if (me) {
      // keep our own walking in step with what the server accepted
      const d = ph.sim.ok ? HW.dist(ph.sim.x, ph.sim.y, me.x, me.y) : Infinity;
      const moving = Math.hypot(inputVector().x, inputVector().y) > 0.01;
      if (!ph.sim.ok || !moving || d > 70) {
        ph.sim.x = me.x;
        ph.sim.y = me.y;
        ph.sim.ok = true;
      }
      $('pe').textContent = me.emoji;
      $('st').style.setProperty('--c', col(msg.playerID));
      $('pcr').textContent = me.carry ? me.carry.e : '';
      $('psc').innerHTML = `${me.points} <small>pts · ${me.items} items</small>`;
    }
    $('pn').textContent = rawName(msg.playerID);

    const results = S.phase === 'results';
    $('ctl').hidden = results;
    $('hint').hidden = results;
    const res = $('phres');
    res.hidden = !results;
    const key = results ? `r${S.round}` : null;
    if (key !== ph.resKey) {
      ph.resKey = key;
      res.innerHTML = results ? resultsHTML(S, true) : '';
      const again = $('again');
      if (again) again.onclick = () => send('newGame');
    }
    phoneTick();
  }

  // The status lines that change with time (called every frame, only touches the page when something changed)
  function phoneTick() {
    if (!last || layoutKey !== 'phone') return;
    const S = last.state.G;
    const me = S.me;
    const t = now();
    let cls = '';
    let html;
    if (S.role !== 'player' || !me) html = 'Joining the game…';
    else if (S.phase === 'lobby') html = '⏳ Waiting for another player…';
    else if (S.phase === 'results') html = 'Game over!';
    else if (t < S.goAt) {
      cls = 'cd';
      const n = Math.ceil((S.goAt - t) / 1000);
      html = n > 0 ? String(n) : 'GO!';
    } else if (me.stunUntil > t) {
      cls = 'stun';
      html = '💫 Stunned!';
    } else if (S.yoinkUntil > t) {
      cls = 'yoink';
      html = `🧲 YOINK MODE ${Math.ceil((S.yoinkUntil - t) / 1000)}s — grab from bases and carriers!`;
    } else if (me.boostUntil > t) {
      cls = 'go';
      html = `⚡ Speed boost ${Math.ceil((me.boostUntil - t) / 1000)}s`;
    } else if (S.specials.some((s) => s.k === 'yoink')) html = '🧲 A yoink magnet is on the field!';
    else html = 'Bring items to your base 🏠';
    const k = cls + '|' + html;
    if (k !== ph.bn) {
      ph.bn = k;
      const el = $('bn');
      el.className = 'bn ' + cls;
      el.textContent = html;
    }

    let hint = '';
    if (me && S.phase === 'playing' && t >= S.goAt) {
      if (me.carry) {
        const home = HW.slotCenter(me.slot);
        const ang = Math.atan2(home.y - ph.sim.y, home.x - ph.sim.x);
        const arrows = ['➡️', '↘️', '⬇️', '↙️', '⬅️', '↖️', '⬆️', '↗️'];
        const a = arrows[(Math.round(ang / (Math.PI / 4)) + 8) % 8];
        hint = me.carry.k === 'b' ? `💣 Hurry! Home is ${a}` : `Take it home ${a}`;
        if (me.carry.k === 'h') hint += ' (heavy!)';
      } else hint = 'Find an item!';
    }
    if (hint !== ph.hint) {
      ph.hint = hint;
      $('hint').textContent = hint;
    }
    const drop = $('dropbtn');
    if (drop) drop.disabled = !(me && me.carry && S.phase === 'playing');
  }

  // Walking: runs every frame on the phone
  function phoneSim(dt) {
    if (!last) return;
    const S = last.state.G;
    const me = S.me;
    const t = now();
    const can = S.role === 'player' && S.phase === 'playing' && t >= S.goAt && me && ph.sim.ok && !leaving;
    let v = can ? inputVector() : { x: 0, y: 0 };
    let moving = Math.hypot(v.x, v.y) > 0.01;
    if (moving) {
      const speed = HW.speedFor(me.boostUntil > t, !!(me.carry && me.carry.k === 'h'), me.stunUntil > t);
      if (speed > 0) {
        const p = HW.moveStep(ph.sim.x, ph.sim.y, v.x, v.y, speed, dt, S.obstacles);
        ph.sim.x = p.x;
        ph.sim.y = p.y;
      } else moving = false;
    }
    const ms = performance.now();
    if ((moving && ms - ph.lastReport >= 200) || (!moving && ph.wasMoving)) {
      send('pos', Math.round(ph.sim.x * 10) / 10, Math.round(ph.sim.y * 10) / 10);
      ph.lastReport = ms;
    }
    ph.wasMoving = moving;
  }

  // ---------------- The animation loop ----------------
  let lastTs = 0;
  function frame(ts) {
    const dt = Math.min(0.05, (ts - lastTs) / 1000 || 0);
    lastTs = ts;
    try {
      if (layoutKey === 'phone') {
        phoneSim(dt);
        phoneTick();
      } else if (layoutKey === 'tv') tvFrame(dt, ts);
      confettiFrame(dt);
    } catch (e) {
      console.error(e);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // "I'm still here": the server drops phones that stay silent
  setInterval(() => {
    if (amPlayer && !leaving) send('ping');
  }, 5000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && amPlayer && !leaving) send('ping');
  });

  // ---------------- Messages from the platform ----------------
  function render(msg) {
    last = msg;
    const S = msg.state.G;
    clockOff = S.now - Date.now();
    if (msg.view === 'player' && msg.playerID != null) {
      if (S.role === 'player') amPlayer = true;
      else if (!leaving && Date.now() - joinSentAt > 2000) {
        joinSentAt = Date.now();
        send('join'); // tells the game this player is here
      }
    }
    handleEvents(S);
    if (isPhone()) phoneScreen(msg);
    else tvScreen(msg);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== parent || !e.data) return;
    if (e.data.type === 'state') render(e.data);
    else if (e.data.type === 'leaving') {
      leaving = true;
      if (amPlayer) {
        // Take this player out of the game first, then let the platform free the seat
        parent.postMessage({ type: 'leave-veto' }, '*');
        send('leave');
        setTimeout(() => parent.postMessage({ type: 'leave' }, '*'), 300);
      } else {
        parent.postMessage({ type: 'leave' }, '*');
      }
    }
  });
  parent.postMessage({ type: 'ready' }, '*');
})();
