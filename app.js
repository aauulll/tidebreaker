(() => {
  'use strict';

  // Koordinat [x, y]. par = total segmen minimum (diverifikasi dengan solver).
  const LEVELS = [
    { w: 5, h: 5, par: 17, slack: 8, pairs: [[[3,1],[4,4]], [[2,4],[4,1]]], walls: [[1,3],[3,2]] },
    { w: 5, h: 5, par: 19, slack: 8, pairs: [[[0,0],[1,2]], [[0,2],[4,3]], [[3,2],[0,4]]], walls: [[0,1],[3,1]] },
    { w: 6, h: 6, par: 21, slack: 8, pairs: [[[2,3],[3,1]], [[0,0],[3,2]], [[0,2],[5,2]]], walls: [[1,2],[5,5],[5,1],[3,4]] },
    { w: 6, h: 6, par: 22, slack: 7, pairs: [[[4,1],[4,5]], [[3,5],[2,3]], [[0,5],[4,4]], [[1,0],[5,0]]], walls: [[2,1],[1,5],[0,2],[4,2]] },
    { w: 7, h: 7, par: 29, slack: 8, pairs: [[[6,3],[2,5]], [[1,4],[6,5]], [[0,4],[0,0]], [[5,1],[4,3]]], walls: [[5,5],[1,3],[3,5],[6,6],[2,1],[3,0]] },
    { w: 8, h: 8, par: 31, slack: 8, pairs: [[[2,4],[4,5]], [[3,1],[1,0]], [[5,4],[6,0]], [[7,1],[6,4]], [[5,5],[3,3]]], walls: [[0,3],[6,2],[3,0],[0,5],[3,6],[4,3],[5,1],[2,3]] }
  ];
  const COLORS = ['#6fc3b8', '#e0b56a', '#8fa8e0', '#d98b9f', '#a9c47f'];
  const NAMES = 'ABCDE';
  const PREFIX = 'tidebreaker_';
  const DIRS = { ArrowUp: [0,-1], ArrowDown: [0,1], ArrowLeft: [-1,0], ArrowRight: [1,0], w: [0,-1], s: [0,1], a: [-1,0], d: [1,0] };

  const $ = id => document.getElementById(id);
  const canvas = $('board');
  const ctx = canvas.getContext('2d');

  // Penyimpanan (aman bila localStorage diblokir)
  const store = {
    get(key, fallback) {
      try {
        const v = JSON.parse(localStorage.getItem(PREFIX + key));
        return v === null ? fallback : v;
      } catch { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* abaikan */ }
    },
    remove(key) {
      try { localStorage.removeItem(PREFIX + key); } catch { /* abaikan */ }
    }
  };

  const loadRecords = () => {
    const raw = store.get('records', []);
    return LEVELS.map((_, i) => {
      const r = (Array.isArray(raw) && raw[i]) || {};
      return { stars: [1,2,3].includes(r.stars) ? r.stars : 0, oc: r.oc === true };
    });
  };

  let records = loadRecords();
  let muted = store.get('mute', false) === true;
  let overclock = store.get('overclock', false) === true;

  let index = 0, level, paths, waste, done, failed;
  let active = null;          // indeks kabel yang sedang dipegang
  let pointerId = null;
  let cursor = [0, 0], showCursor = false;
  let flash = null;           // sel tabrakan untuk disorot
  let timeLeft = 0, timer = null, deadline = 0;

  // Audio
  let audio = null;
  function tone(freq, dur = 0.04, type = 'square', vol = 0.04, delay = 0) {
    if (muted) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audio = audio || new AC();
      if (audio.state === 'suspended') audio.resume();
      const t = audio.currentTime + delay;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(vol, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(audio.destination);
      osc.start(t);
      osc.stop(t + dur);
    } catch { /* audio tidak tersedia */ }
  }
  const sfx = {
    step: () => tone(620),
    back: () => tone(420),
    link: () => { tone(660, .08, 'triangle', .08); tone(990, .1, 'triangle', .08, .07); },
    cut:  () => tone(150, .14, 'sawtooth', .07),
    deny: () => tone(110, .09, 'square', .05),
    win:  () => [523, 659, 784, 1047].forEach((f, i) => tone(f, .14, 'triangle', .09, i * .09)),
    lose: () => [300, 220, 160].forEach((f, i) => tone(f, .18, 'sawtooth', .06, i * .13))
  };

  // Bantuan papan 
  const same = (a, b) => a[0] === b[0] && a[1] === b[1];
  const inBounds = ([x, y]) => x >= 0 && y >= 0 && x < level.w && y < level.h;
  const isWall = c => level.walls.some(w => same(w, c));
  const terminalAt = c => level.pairs.findIndex(p => p.some(t => same(t, c)));
  const cableAt = c => paths.findIndex(p => p.some(q => same(q, c)));
  const isLinked = i => {
    const p = paths[i];
    return p.length > 1 && level.pairs[i].some(t => same(t, p[p.length - 1]));
  };
  const budget = () => level.par + level.slack;
  const spent = () => waste + paths.reduce((n, p) => n + Math.max(0, p.length - 1), 0);
  const locked = () => done || failed;
  const unlocked = i => i === 0 || records[i - 1].stars > 0 || records[i].stars > 0;

  function say(msg) { $('status').textContent = msg; }

  function jolt(strength) {
    if (!overclock) return;
    const stage = $('stage');
    stage.classList.remove('shake');
    void stage.offsetWidth;   // mulai ulang animasi
    stage.classList.add('shake');
    if (navigator.vibrate && navigator.userActivation?.hasBeenActive !== false) navigator.vibrate(strength);
  }

  function collide(cell, msg) {
    flash = cell;
    setTimeout(() => { flash = null; draw(); }, 260);
    say(msg);
    jolt(40);
  }

  // Level & simpan status
  // Papan yang disimpan diputar ulang dengan validasi agar data rusak tidak diterima.
  function validBoard(b) {
    if (!b || !Array.isArray(b.paths) || b.paths.length !== level.pairs.length) return false;
    if (!Number.isInteger(b.waste) || b.waste < 0) return false;
    const used = new Set();
    return b.paths.every((p, i) => {
      if (!Array.isArray(p)) return false;
      if (p.length === 0) return true;
      return p.every((c, k) => {
        if (!Array.isArray(c) || !c.every(Number.isInteger) || !inBounds(c) || isWall(c)) return false;
        const key = c.join();
        if (used.has(key)) return false;
        used.add(key);
        const t = terminalAt(c);
        if (t >= 0 && t !== i) return false;
        if (k === 0) return t === i;
        if (t === i && k !== p.length - 1) return false;
        return Math.abs(c[0] - p[k-1][0]) + Math.abs(c[1] - p[k-1][1]) === 1;
      });
    });
  }

  const saveBoard = () => store.set('board_' + index, { paths, waste });

  function loadLevel(i, fresh = false) {
    stopTimer();
    index = i;
    level = LEVELS[i];
    paths = level.pairs.map(() => []);
    waste = 0;
    done = failed = false;
    active = pointerId = flash = null;
    cursor = level.pairs[0][0].slice();
    // Dalam overclock papan selalu mulai bersih agar batas waktu tetap adil.
    const saved = store.get('board_' + i, null);
    if (fresh || overclock) store.remove('board_' + i);
    else if (validBoard(saved)) { paths = saved.paths; waste = saved.waste; }
    timeLeft = 20 + level.par * 2;
    done = paths.every((_, k) => isLinked(k));
    store.set('current', i);
    $('overlay').hidden = true;
    say(done ? 'Level ini sudah selesai. Tekan Reset untuk main lagi.' : 'Sambungkan setiap pasangan terminal.');
    render();
  }

  // Timer overclock
  function startTimer() {
    if (!overclock || timer || locked()) return;
    deadline = performance.now() + timeLeft * 1000;
    timer = setInterval(tick, 200);
  }
  function stopTimer() { clearInterval(timer); timer = null; }
  function tick() {
    const left = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
    if (left === timeLeft) return;
    timeLeft = left;
    if (left <= 10 && left > 0) { tone(880, .03); jolt(15); }
    if (left === 0) fail('Waktu habis', 'Inti overclock terlalu panas.');
    updatePanel();
  }

  function showOverlay(title, text, canNext) {
    $('o-title').textContent = title;
    $('o-text').textContent = text;
    $('o-next').hidden = !canNext;
    $('overlay').hidden = false;
    (canNext ? $('o-next') : $('o-retry')).focus();
  }

  function fail(title, text) {
    stopTimer();
    failed = true;
    active = pointerId = null;
    sfx.lose();
    say(title + '. ' + text);
    showOverlay(title, text, false);
    draw();
  }

  function win() {
    stopTimer();
    done = true;
    active = pointerId = null;
    const extra = spent() - level.par;
    const stars = extra <= 0 ? 3 : extra <= Math.floor(level.slack / 2) ? 2 : 1;
    const r = records[index];
    r.stars = Math.max(r.stars, stars);
    r.oc = r.oc || overclock;
    store.set('records', records);
    sfx.win();
    const last = index === LEVELS.length - 1;
    const text = '★'.repeat(stars) + '☆'.repeat(3 - stars) + ` · ${spent()} langkah (optimal ${level.par})`;
    say('Semua tersambung. ' + text);
    showOverlay(last ? 'Semua level tuntas' : 'Level selesai', text, !last);
  }

  // Menggambar kabel
  function grab(cell) {
    if (locked() || !inBounds(cell)) return false;
    const t = terminalAt(cell);
    const c = cableAt(cell);
    if (t >= 0) {
      const p = paths[t];
      // Ujung kabel yang belum tersambung = lanjutkan; terminal lain = mulai ulang.
      if (!(p.length && same(p[p.length - 1], cell) && !isLinked(t))) paths[t] = [cell.slice()];
      active = t;
    } else if (c >= 0) {
      paths[c].length = paths[c].findIndex(q => same(q, cell)) + 1;
      active = c;
    } else return false;
    sfx.step();
    say(`Memegang kabel ${NAMES[active]}.`);
    startTimer();
    saveBoard();
    render();
    return true;
  }

  // Satu langkah ortogonal dari ujung kabel aktif. Mengembalikan true bila bergerak.
  function extend(cell) {
    if (active === null || locked()) return false;
    const path = paths[active];
    const head = path[path.length - 1];
    if (Math.abs(cell[0] - head[0]) + Math.abs(cell[1] - head[1]) !== 1 || !inBounds(cell)) return false;

    const own = path.findIndex(q => same(q, cell));
    if (own >= 0) {                       // mundur: langkah dikembalikan
      path.length = own + 1;
      sfx.back();
      saveBoard(); render();
      return true;
    }
    if (isLinked(active)) return false;
    if (isWall(cell)) { sfx.deny(); collide(cell, 'Tabrakan: blok tidak bisa dilewati.'); draw(); return false; }
    const t = terminalAt(cell);
    if (t >= 0 && t !== active) { sfx.deny(); collide(cell, `Tabrakan: itu terminal ${NAMES[t]}.`); draw(); return false; }
    if (spent() >= budget()) { sfx.deny(); collide(cell, 'Langkah habis. Mundur, atau Reset level.'); draw(); return false; }

    const other = cableAt(cell);
    if (other >= 0) {                     // potong kabel lain di sel ini
      const k = paths[other].findIndex(q => same(q, cell));
      const before = paths[other].length - 1;
      paths[other].length = k;
      if (k === 1) paths[other] = [];
      waste += before - Math.max(0, k - 1);
      sfx.cut();
      collide(cell, `Kabel ${NAMES[other]} terpotong.`);
    }
    path.push(cell.slice());

    if (isLinked(active)) {
      sfx.link();
      say(`Kabel ${NAMES[active]} tersambung.`);
      saveBoard();
      if (paths.every((_, i) => isLinked(i))) win();
      else active = pointerId = null;
    } else {
      if (other < 0) { sfx.step(); }
      saveBoard();
    }
    render();
    return true;
  }

  function release() {
    if (active === null) return;
    if (paths[active].length === 1) paths[active] = [];
    active = pointerId = null;
    saveBoard(); render();
  }

  // Gerakan pointer cepat dipecah menjadi langkah-langkah ortogonal.
  function dragTo(cell) {
    for (let guard = 0; active !== null && guard < 20; guard++) {
      const head = paths[active][paths[active].length - 1];
      const dx = cell[0] - head[0], dy = cell[1] - head[1];
      if (!dx && !dy) return;
      const xStep = dx ? [head[0] + Math.sign(dx), head[1]] : null;
      const yStep = dy ? [head[0], head[1] + Math.sign(dy)] : null;
      const [first, second] = Math.abs(dx) >= Math.abs(dy) ? [xStep, yStep] : [yStep, xStep];
      if (!extend(first) && !(second && extend(second))) return;
    }
  }

  // Render
  function render() { updatePanel(); updateLevels(); draw(); }

  function updatePanel() {
    const left = budget() - spent();
    $('s-level').textContent = `${index + 1}/${LEVELS.length}`;
    $('s-steps').textContent = left;
    $('s-steps').className = left <= 3 && !done ? 'low' : '';
    $('s-links').textContent = `${paths.filter((_, i) => isLinked(i)).length}/${paths.length}`;
    $('s-timelabel').textContent = overclock ? 'Waktu' : 'Bintang';
    $('s-time').textContent = overclock ? timeLeft + 's' : (records[index].stars ? '★'.repeat(records[index].stars) : '–');
    $('s-time').className = overclock && timeLeft <= 10 ? 'low' : '';
    $('overclock').setAttribute('aria-pressed', overclock);
    $('mute').setAttribute('aria-pressed', !muted);
    $('mute').textContent = muted ? 'Senyap' : 'Suara';
  }

  const levelButtons = LEVELS.map((_, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.addEventListener('click', () => { loadLevel(i); canvas.focus(); });
    $('levels').appendChild(b);
    return b;
  });

  function updateLevels() {
    levelButtons.forEach((b, i) => {
      const r = records[i];
      b.disabled = !unlocked(i);
      b.setAttribute('aria-current', i === index);
      b.setAttribute('aria-label', `Level ${i + 1}, ${r.stars} bintang${r.oc ? ', tuntas overclock' : ''}${b.disabled ? ', terkunci' : ''}`);
      const small = document.createElement('small');
      small.textContent = '★'.repeat(r.stars) + (r.oc ? '⚡' : '');
      b.replaceChildren(String(i + 1), small);
    });
  }

  let size = 0;
  function draw() {
    if (!size || !level) return;
    const cs = size / level.w;
    const mid = c => [(c[0] + .5) * cs, (c[1] + .5) * cs];
    ctx.clearRect(0, 0, size, size);

    ctx.strokeStyle = '#2a3e4a';
    ctx.lineWidth = 1;
    for (let i = 1; i < level.w; i++) {
      const p = Math.round(i * cs) + .5;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
    }
    ctx.fillStyle = '#3d5661';
    for (let x = 0; x < level.w; x++) for (let y = 0; y < level.h; y++) ctx.fillRect((x + .5) * cs - 1, (y + .5) * cs - 1, 2, 2);

    for (const [x, y] of level.walls) {
      ctx.save();
      ctx.beginPath(); ctx.rect(x * cs + 4, y * cs + 4, cs - 8, cs - 8);
      ctx.fillStyle = '#1d3039'; ctx.fill(); ctx.clip();
      ctx.strokeStyle = '#4a6572';
      ctx.beginPath();
      for (let k = -cs; k < cs; k += 8) { ctx.moveTo(x * cs + k, y * cs + cs); ctx.lineTo(x * cs + k + cs, y * cs); }
      ctx.stroke(); ctx.restore();
    }

    ctx.lineCap = ctx.lineJoin = 'round';
    paths.forEach((p, i) => {
      if (p.length < 2) return;
      ctx.strokeStyle = COLORS[i];
      ctx.globalAlpha = isLinked(i) ? 1 : .7;
      ctx.lineWidth = cs * .22;
      ctx.beginPath();
      p.forEach((c, k) => ctx[k ? 'lineTo' : 'moveTo'](...mid(c)));
      ctx.stroke();
      ctx.globalAlpha = 1;
    });

    level.pairs.forEach((pair, i) => pair.forEach(t => {
      const [cx, cy] = mid(t);
      ctx.beginPath(); ctx.arc(cx, cy, cs * .3, 0, Math.PI * 2);
      ctx.fillStyle = isLinked(i) ? COLORS[i] : '#15232c'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = COLORS[i]; ctx.stroke();
      ctx.fillStyle = isLinked(i) ? '#0f1a21' : COLORS[i];
      ctx.font = `600 ${Math.round(cs * .28)}px ui-monospace, monospace`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(NAMES[i], cx, cy + 1);
    }));

    if (flash) {
      ctx.strokeStyle = '#e07a6f'; ctx.lineWidth = 3;
      ctx.strokeRect(flash[0] * cs + 3, flash[1] * cs + 3, cs - 6, cs - 6);
    }
    if (showCursor) {
      ctx.strokeStyle = active === null ? '#d6e2e6' : COLORS[active];
      ctx.lineWidth = 2; ctx.setLineDash(active === null ? [5, 4] : []);
      ctx.strokeRect(cursor[0] * cs + 5, cursor[1] * cs + 5, cs - 10, cs - 10);
      ctx.setLineDash([]);
    }
  }

  function resize() {
    size = canvas.clientWidth;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvas.height = Math.round(size * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  // Input
  const cellOf = e => {
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left - canvas.clientLeft, y = e.clientY - r.top - canvas.clientTop;
    return [Math.floor(x / canvas.clientWidth * level.w), Math.floor(y / canvas.clientHeight * level.h)];
  };

  canvas.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    showCursor = false;
    const cell = cellOf(e);
    release();
    if (grab(cell)) {
      pointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
    } else draw();
  });
  canvas.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId) return;
    const cell = cellOf(e);
    if (inBounds(cell)) dragTo(cell);
  });
  ['pointerup', 'pointercancel'].forEach(type => canvas.addEventListener(type, e => {
    if (e.pointerId === pointerId) release();
  }));

  function moveCursor([dx, dy]) {
    const next = [cursor[0] + dx, cursor[1] + dy];
    if (!inBounds(next)) return;
    if (active === null) { cursor = next; tone(520, .02, 'square', .02); }
    else {
      const held = active;
      if (extend(next)) cursor = next;
      if (active === null && !done) say(`Kabel ${NAMES[held]} tersambung.`);
    }
    draw();
  }

  document.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (key === 'r') return loadLevel(index, true);
    if (key === 'm') return toggleMute();
    if (key === 'o') return toggleOverclock();
    const n = Number(key) - 1;
    if (Number.isInteger(n) && n >= 0 && n < LEVELS.length) { if (unlocked(n)) loadLevel(n); return; }
    // Tombol dan summary tetap memakai perilaku bawaan untuk Spasi/Enter.
    if (e.target.closest('button, summary')) return;

    if (DIRS[key]) {
      e.preventDefault();
      showCursor = true;
      moveCursor(DIRS[key]);
    } else if (key === ' ' || key === 'Enter') {
      e.preventDefault();
      if (e.repeat) return;
      showCursor = true;
      if (active !== null) { release(); say('Kabel dilepas.'); }
      else if (!grab(cursor.slice())) say('Arahkan kursor ke terminal atau kabel.');
      draw();
    } else if (key === 'Backspace' && active !== null) {
      e.preventDefault();
      const p = paths[active];
      if (p.length > 1) { const prev = p[p.length - 2]; if (extend(prev)) cursor = prev.slice(); draw(); }
    } else if (key === 'Escape') release();
  });

  function toggleMute() {
    muted = !muted;
    store.set('mute', muted);
    updatePanel();
    sfx.step();
  }
  function toggleOverclock() {
    overclock = !overclock;
    store.set('overclock', overclock);
    sfx.step();
    loadLevel(index, true);
    say(overclock ? `Overclock aktif: ${timeLeft} detik, mulai saat langkah pertama.` : 'Overclock mati.');
  }

  $('mute').addEventListener('click', toggleMute);
  $('overclock').addEventListener('click', toggleOverclock);
  $('reset').addEventListener('click', () => { loadLevel(index, true); canvas.focus(); });
  $('o-retry').addEventListener('click', () => { loadLevel(index, true); canvas.focus(); });
  $('o-next').addEventListener('click', () => { loadLevel(index + 1); canvas.focus(); });
  $('wipe').addEventListener('click', () => {
    if (!window.confirm('Hapus semua bintang dan status level?')) return;
    store.remove('records');
    LEVELS.forEach((_, i) => store.remove('board_' + i));
    records = loadRecords();
    loadLevel(0, true);
  });

  const start = store.get('current', 0);
  loadLevel(Number.isInteger(start) && LEVELS[start] && unlocked(start) ? start : 0);
  new ResizeObserver(resize).observe(canvas);
})();