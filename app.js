'use strict';

// ---------- Config (world units: 1 cell = 1) ----------
const WALL = 0.12;        // wall thickness
const RADIUS = 0.26;      // ball radius
const ACCEL = 28;         // cells/s^2 at full tilt
const MAX_TILT = 30;      // degrees mapped to full acceleration
const FRICTION = 2.2;     // velocity damping per second
const BOUNCE = 0.3;
const SHAKE_THRESHOLD = 28; // m/s^2 beyond gravity-ish

const $ = id => document.getElementById(id);
const canvas = $('game');
const ctx = canvas.getContext('2d');

// ---------- State ----------
let level = 1, cols, rows, walls, maze;
let ball = { x: 0.5, y: 0.5, vx: 0, vy: 0 };
let running = false, startTime = 0, elapsed = 0;
let tilt = { x: 0, y: 0 };         // normalized -1..1 in screen space
let raw = { beta: null, gamma: null };
let cal = { beta: 0, gamma: 0 };
let usingSensor = false, sensorListening = false, gotMotion = false;
const keys = {};
let drag = null;

// ---------- Maze generation (recursive backtracker) ----------
function generate(c, r) {
  cols = c; rows = r;
  // cell flags: bit0 N, bit1 E, bit2 S, bit3 W walls present
  maze = Array.from({ length: r }, () => Array(c).fill(15));
  const seen = Array.from({ length: r }, () => Array(c).fill(false));
  const dirs = [[0, -1, 1, 4], [1, 0, 2, 8], [0, 1, 4, 1], [-1, 0, 8, 2]];
  const stack = [[0, 0]];
  seen[0][0] = true;
  while (stack.length) {
    const [x, y] = stack[stack.length - 1];
    const opts = dirs.filter(([dx, dy]) => {
      const nx = x + dx, ny = y + dy;
      return nx >= 0 && ny >= 0 && nx < c && ny < r && !seen[ny][nx];
    });
    if (!opts.length) { stack.pop(); continue; }
    const [dx, dy, a, b] = opts[Math.floor(Math.random() * opts.length)];
    maze[y][x] &= ~a;
    maze[y + dy][x + dx] &= ~b;
    seen[y + dy][x + dx] = true;
    stack.push([x + dx, y + dy]);
  }
  // Build wall rectangles {x0,y0,x1,y1}
  walls = [];
  const h = WALL / 2;
  for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) {
    const f = maze[y][x];
    if (f & 1) walls.push({ x0: x - h, y0: y - h, x1: x + 1 + h, y1: y + h });
    if (f & 8) walls.push({ x0: x - h, y0: y - h, x1: x + h, y1: y + 1 + h });
    if (y === r - 1 && (f & 4)) walls.push({ x0: x - h, y0: r - h, x1: x + 1 + h, y1: r + h });
    if (x === c - 1 && (f & 2)) walls.push({ x0: c - h, y0: y - h, x1: c + h, y1: y + 1 + h });
  }
}

function newLevel() {
  const size = Math.min(5 + level, 18);
  generate(size, Math.round(size * 1.5));
  ball = { x: 0.5, y: 0.5, vx: 0, vy: 0 };
  elapsed = 0;
  $('level').textContent = level;
  $('time').textContent = '0.0s';
  updateBest();
  resize();
}

// ---------- Layout ----------
let scale = 1, ox = 0, oy = 0;
function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (!cols) return;
  scale = Math.min(w / (cols + WALL), h / (rows + WALL));
  ox = (w - cols * scale) / 2;
  oy = (h - rows * scale) / 2;
}
addEventListener('resize', resize);

// ---------- Sensors ----------
function screenAngle() {
  return (screen.orientation && screen.orientation.angle) || window.orientation || 0;
}

function onOrientation(e) {
  if (e.beta == null || e.gamma == null) return;
  raw.beta = e.beta; raw.gamma = e.gamma;
  usingSensor = true;
}

let lastShake = 0;
function onMotion(e) {
  const a = e.acceleration; // gravity-free when available
  if (!a || a.x == null) return;
  const mag = Math.hypot(a.x, a.y, a.z);
  const now = performance.now();
  if (mag > SHAKE_THRESHOLD && now - lastShake > 1500) {
    lastShake = now;
    if (running) { vibrate(80); newLevel(); startTime = performance.now(); }
  }
}

// Fallback: if deviceorientation never fires, derive tilt from gravity via devicemotion.
function onMotionGravity(e) {
  if (usingSensor) return;
  const g = e.accelerationIncludingGravity;
  if (!g || g.x == null) return;
  gotMotion = true;
  raw.gamma = Math.max(-90, Math.min(90, g.x * 9));  // ~ degrees
  raw.beta = Math.max(-90, Math.min(90, -g.y * 9));
}

function readTilt() {
  if (raw.beta == null) return;
  const b = raw.beta - cal.beta, g = raw.gamma - cal.gamma;
  let x, y;
  switch (((screenAngle() % 360) + 360) % 360) {
    case 90:  x = b;  y = -g; break;
    case 180: x = -g; y = -b; break;
    case 270: x = -b; y = g;  break;
    default:  x = g;  y = b;
  }
  const n = v => Math.max(-1, Math.min(1, v / MAX_TILT));
  tilt.x = n(x); tilt.y = n(y);
}

function enableSensors() {
  // Must be called synchronously from the click handler (user gesture).
  const reqs = [];
  if (typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function') {
    reqs.push(DeviceOrientationEvent.requestPermission());
  }
  if (typeof DeviceMotionEvent !== 'undefined' &&
      typeof DeviceMotionEvent.requestPermission === 'function') {
    reqs.push(DeviceMotionEvent.requestPermission());
  }
  if (!sensorListening) {
    sensorListening = true;
    addEventListener('deviceorientation', onOrientation);
    addEventListener('devicemotion', onMotion);
    addEventListener('devicemotion', onMotionGravity);
  }
  return Promise.all(reqs).then(r => r.every(x => x === 'granted')).catch(() => false);
}

function vibrate(ms) { if (navigator.vibrate) navigator.vibrate(ms); }

// ---------- Desktop fallback input ----------
addEventListener('keydown', e => { keys[e.key] = true; });
addEventListener('keyup', e => { keys[e.key] = false; });
canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY }; });
addEventListener('pointerup', () => { drag = null; });
addEventListener('pointermove', e => {
  if (!drag || usingSensor || gotMotion) return;
  tilt.x = Math.max(-1, Math.min(1, (e.clientX - drag.x) / 80));
  tilt.y = Math.max(-1, Math.min(1, (e.clientY - drag.y) / 80));
});

function fallbackInput() {
  if (usingSensor || gotMotion) return;
  if (drag) return; // pointer drives tilt
  const kx = (keys.ArrowRight || keys.d ? 1 : 0) - (keys.ArrowLeft || keys.a ? 1 : 0);
  const ky = (keys.ArrowDown || keys.s ? 1 : 0) - (keys.ArrowUp || keys.w ? 1 : 0);
  tilt.x = kx; tilt.y = ky;
}

// ---------- Physics ----------
function collide() {
  const cx0 = Math.floor(ball.x) - 1, cy0 = Math.floor(ball.y) - 1;
  for (const w of walls) {
    if (w.x1 < cx0 || w.x0 > cx0 + 3 || w.y1 < cy0 || w.y0 > cy0 + 3) continue;
    const px = Math.max(w.x0, Math.min(ball.x, w.x1));
    const py = Math.max(w.y0, Math.min(ball.y, w.y1));
    let dx = ball.x - px, dy = ball.y - py;
    const d2 = dx * dx + dy * dy;
    if (d2 >= RADIUS * RADIUS) continue;
    let nx, ny, pen;
    if (d2 > 1e-9) {
      const d = Math.sqrt(d2);
      nx = dx / d; ny = dy / d; pen = RADIUS - d;
    } else { // center inside wall: push out along shortest axis
      const l = ball.x - w.x0, r = w.x1 - ball.x, t = ball.y - w.y0, b = w.y1 - ball.y;
      const m = Math.min(l, r, t, b);
      nx = m === l ? -1 : m === r ? 1 : 0;
      ny = m === t ? -1 : m === b ? 1 : 0;
      pen = m + RADIUS;
    }
    ball.x += nx * pen; ball.y += ny * pen;
    const vn = ball.vx * nx + ball.vy * ny;
    if (vn < 0) {
      ball.vx -= (1 + BOUNCE) * vn * nx;
      ball.vy -= (1 + BOUNCE) * vn * ny;
      if (-vn > 2.5) vibrate(10);
    }
  }
}

function step(dt) {
  readTilt();
  fallbackInput();
  ball.vx += tilt.x * ACCEL * dt;
  ball.vy += tilt.y * ACCEL * dt;
  const damp = Math.exp(-FRICTION * dt);
  ball.vx *= damp; ball.vy *= damp;
  // Substep so fast balls can't tunnel through walls
  const speed = Math.hypot(ball.vx, ball.vy);
  const n = Math.max(1, Math.ceil(speed * dt / 0.08));
  for (let i = 0; i < n; i++) {
    ball.x += ball.vx * dt / n;
    ball.y += ball.vy * dt / n;
    collide();
  }
  // Goal: bottom-right cell
  if (Math.hypot(ball.x - (cols - 0.5), ball.y - (rows - 0.5)) < 0.3) win();
}

// ---------- Flow ----------
function bestKey() { return 'tiltmaze-best-' + level; }
function updateBest() {
  const b = localStorage.getItem(bestKey());
  $('best').textContent = b ? (+b).toFixed(1) + 's' : '–';
}

function win() {
  running = false;
  vibrate([60, 40, 120]);
  const prev = parseFloat(localStorage.getItem(bestKey()));
  const record = !prev || elapsed < prev;
  if (record) localStorage.setItem(bestKey(), elapsed);
  $('title').textContent = 'Level ' + level + ' cleared!';
  $('msg').textContent = `Time: ${elapsed.toFixed(1)}s${record ? ' – new best!' : ''}`;
  $('start').textContent = 'Next level';
  level++;
  $('overlay').classList.remove('hidden');
}

function begin() {
  newLevel();
  // Calibrate: treat the current pose as flat
  if (raw.beta != null) { cal.beta = raw.beta; cal.gamma = raw.gamma; }
  $('overlay').classList.add('hidden');
  startTime = performance.now();
  running = true;
}

$('start').addEventListener('click', () => {
  // Request permission first, synchronously inside the gesture.
  const p = enableSensors();
  if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
  if (screen.orientation && screen.orientation.lock) screen.orientation.lock('portrait').catch(() => {});
  p.then(async ok => {
    if (!ok) $('hint').textContent = 'Motion access denied – reload and allow it, or use keys/drag.';
    await new Promise(r => setTimeout(r, 200)); // let a first reading arrive for calibration
    begin();
    setTimeout(() => {
      if (!usingSensor && !gotMotion) {
        $('hint').textContent = window.isSecureContext
          ? 'No sensor data received. Use arrow keys or drag.'
          : 'Not HTTPS – browsers block motion sensors. Serve over HTTPS.';
        showHint();
      }
    }, 1500);
  });
});

function showHint() {
  $('title').textContent = 'No motion data';
  $('msg').textContent = $('hint').textContent;
  $('hint').textContent = '';
  $('start').textContent = 'Play anyway';
  $('overlay').classList.remove('hidden');
  running = false;
}

// ---------- Render ----------
function draw() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  if (!cols) return;
  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  // floor
  ctx.fillStyle = '#171c27';
  ctx.fillRect(0, 0, cols, rows);
  // goal
  ctx.fillStyle = '#3ddc84';
  ctx.beginPath(); ctx.arc(cols - 0.5, rows - 0.5, 0.3, 0, 7); ctx.fill();
  // walls
  ctx.fillStyle = '#4f8cff';
  for (const k of walls) ctx.fillRect(k.x0, k.y0, k.x1 - k.x0, k.y1 - k.y0);
  // ball shadow + ball
  ctx.fillStyle = 'rgba(0,0,0,.35)';
  ctx.beginPath(); ctx.arc(ball.x + 0.04, ball.y + 0.05, RADIUS, 0, 7); ctx.fill();
  const g = ctx.createRadialGradient(ball.x - 0.08, ball.y - 0.08, 0.02, ball.x, ball.y, RADIUS);
  g.addColorStop(0, '#fff2b0'); g.addColorStop(1, '#ffb400');
  ctx.fillStyle = g;
  ctx.beginPath(); ctx.arc(ball.x, ball.y, RADIUS, 0, 7); ctx.fill();
  ctx.restore();
  ctx.fillStyle = '#8892a6'; ctx.font = '11px monospace';
  ctx.fillText(`b:${raw.beta == null ? '-' : raw.beta.toFixed(0)} g:${raw.gamma == null ? '-' : raw.gamma.toFixed(0)} t:${tilt.x.toFixed(2)},${tilt.y.toFixed(2)}`, 6, h - 6);
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000);
  last = now;
  if (running) {
    step(dt);
    elapsed = (now - startTime) / 1000;
    $('time').textContent = elapsed.toFixed(1) + 's';
  }
  draw();
  requestAnimationFrame(frame);
}

// ---------- Init ----------
if (!('DeviceOrientationEvent' in window)) {
  $('hint').textContent = 'No motion sensors detected – use arrow keys or drag.';
} else {
  $('hint').textContent = 'Hold the device flat-ish; the starting pose is your "level".';
}
generate(6, 9);
resize();
requestAnimationFrame(frame);

if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
