// ===== Canvas setup (pixel art) =====
const canvas = document.getElementById("game");
const ctx = canvas.getContext("2d");
ctx.imageSmoothingEnabled = false;

// Internal render surface (retro)
const IW = 320, IH = 180, SCALE = 4;
const off = document.createElement("canvas");
off.width = IW;
off.height = IH;
const octx = off.getContext("2d");
octx.imageSmoothingEnabled = false;

function blit() {
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(off, 0, 0, IW * SCALE, IH * SCALE);
}

// ===== Progress from backend =====
const p = window.PROGRESS || {};

// ===== Input =====
const keys = new Set();
window.addEventListener("keydown", (e) => {
  const key = e.key.toLowerCase();
  keys.add(key);

  if (key === "p") state.paused = !state.paused;
  if (key === "r") resetRun();
});

window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));

// ===== Game state =====
const state = {
  paused: false,
  over: false,

  wave: p.wave || 1,
  score: p.score || 0,
  gems: p.gems || 0,

  lastTime: performance.now(),

  mobs: [],
  bullets: [],
  gemsDrops: [],

  playerShootTimer: 0,

  // wave system
  mobsToSpawn: 0,
  mobsSpawned: 0,
  mobsKilledThisWave: 0,
  spawnTimer: 0,
  spawnInterval: 1100,

  // UI
  message: "",
};

// ===== Player =====
const player = {
  x: IW / 2,
  y: IH / 2,
  r: 5,

  hp: p.hp_max || 30,
  hpMax: p.hp_max || 30,

  speed: p.speed || 0.95,
  range: 90,
  dmg: p.damage || 4,

  critChance: 0.10,
  critMult: p.crit_mult || 1.50,

  fireMs: 450,

  gemPickupRadius: 16,
  gemMagnetRadius: 40,
  gemMagnetSpeed: 1.4,

  hasPierce: !!p.has_pierce,
  hasHealOnWave: !!p.has_heal_bonus,
  hasGemBonus: !!p.has_gem_bonus,
};

// ===== Helpers =====
function clamp(v, a, b) {
  return Math.max(a, Math.min(b, v));
}

function dist2(ax, ay, bx, by) {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

function rand(a, b) {
  return a + Math.random() * (b - a);
}

function resetRun() {
  state.paused = false;
  state.over = false;

  state.mobs = [];
  state.bullets = [];
  state.gemsDrops = [];

  state.playerShootTimer = 0;
  state.mobsSpawned = 0;
  state.mobsKilledThisWave = 0;
  state.spawnTimer = 0;

  player.x = IW / 2;
  player.y = IH / 2;
  player.hp = player.hpMax;

  sent = false;
  waveSent = false;

  startWave();
}

function startWave() {
  state.mobs = [];
  state.bullets = [];
  state.gemsDrops = [];

  state.mobsSpawned = 0;
  state.mobsKilledThisWave = 0;

  state.mobsToSpawn = 5 + state.wave * 2;
  state.spawnTimer = 0;
  state.spawnInterval = Math.max(700, 1400 - state.wave * 60);

  player.hp = player.hpMax;

  if (player.hasHealOnWave) {
    player.hp = Math.min(player.hpMax, player.hp + 6);
  }

  state.message = `Wave ${state.wave}`;
  waveSent = false;
}

function spawnMob() {
  const side = Math.floor(Math.random() * 4);
  let x, y;

  if (side === 0) { x = -10; y = rand(0, IH); }
  if (side === 1) { x = IW + 10; y = rand(0, IH); }
  if (side === 2) { x = rand(0, IW); y = -10; }
  if (side === 3) { x = rand(0, IW); y = IH + 10; }

  const isTank = state.wave >= 4 && Math.random() < 0.18;

  state.mobs.push({
    x,
    y,
    r: isTank ? 7 : 6,
    hp: isTank ? 14 + Math.floor(state.wave * 0.5) : 4 + Math.floor(state.wave * 0.4),
    speed: isTank ? 0.18 : 0.30,
    shootMs: isTank ? 2200 : 1700,
    shootTimer: 0,
    pattern: Math.floor(Math.random() * 3),
    isTank
  });

  state.mobsSpawned += 1;
}

function spawnGem(x, y, value = 1) {
  if (player.hasGemBonus) value += 1;
  state.gemsDrops.push({ x, y, r: 3, value });
}

function getNearestMobInRange() {
  let best = null;
  let bestD2 = Infinity;
  const r2 = player.range * player.range;

  for (const m of state.mobs) {
    const d2 = dist2(player.x, player.y, m.x, m.y);
    if (d2 <= r2 && d2 < bestD2) {
      bestD2 = d2;
      best = m;
    }
  }

  return best;
}

function shoot(fromX, fromY, toX, toY, speed, dmg, owner) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const len = Math.hypot(dx, dy) || 1;

  const vx = (dx / len) * speed;
  const vy = (dy / len) * speed;

  const isCrit = owner === "player" && Math.random() < player.critChance;
  const finalDmg = isCrit ? Math.round(dmg * player.critMult) : dmg;

  state.bullets.push({
    x: fromX,
    y: fromY,
    vx,
    vy,
    r: owner === "player" ? 2 : 3,
    dmg: finalDmg,
    owner,
    pierce: owner === "player" && player.hasPierce,
    isCrit
  });
}

function rotate(vx, vy, ang) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return {
    vx: vx * c - vy * s,
    vy: vx * s + vy * c
  };
}

function mobFire(mob) {
  const dx = player.x - mob.x;
  const dy = player.y - mob.y;
  const len = Math.hypot(dx, dy) || 1;

  const vx = (dx / len) * 0.85;
  const vy = (dy / len) * 0.85;

  if (mob.pattern === 0) {
    state.bullets.push({ x: mob.x, y: mob.y - 6, vx, vy, r: 3, dmg: 3, owner: "mob" });
    state.bullets.push({ x: mob.x, y: mob.y,     vx, vy, r: 3, dmg: 3, owner: "mob" });
    state.bullets.push({ x: mob.x, y: mob.y + 6, vx, vy, r: 3, dmg: 3, owner: "mob" });
  } else if (mob.pattern === 1) {
    state.bullets.push({ x: mob.x - 6, y: mob.y, vx, vy, r: 3, dmg: 3, owner: "mob" });
    state.bullets.push({ x: mob.x,     y: mob.y, vx, vy, r: 3, dmg: 3, owner: "mob" });
    state.bullets.push({ x: mob.x + 6, y: mob.y, vx, vy, r: 3, dmg: 3, owner: "mob" });
  } else {
    const a = 12 * Math.PI / 180;
    const vL = rotate(vx, vy, -a);
    const vR = rotate(vx, vy,  a);

    state.bullets.push({ x: mob.x, y: mob.y, vx: vL.vx, vy: vL.vy, r: 3, dmg: 3, owner: "mob" });
    state.bullets.push({ x: mob.x, y: mob.y, vx,        vy,        r: 3, dmg: 3, owner: "mob" });
    state.bullets.push({ x: mob.x, y: mob.y, vx: vR.vx, vy: vR.vy, r: 3, dmg: 3, owner: "mob" });
  }
}

function update(dtMs) {
  if (state.paused || state.over) return;

  // player movement
  let mx = 0;
  let my = 0;
  if (keys.has("w") || keys.has("arrowup")) my -= 1;
  if (keys.has("s") || keys.has("arrowdown")) my += 1;
  if (keys.has("a") || keys.has("arrowleft")) mx -= 1;
  if (keys.has("d") || keys.has("arrowright")) mx += 1;

  if (mx !== 0 || my !== 0) {
    const len = Math.hypot(mx, my);
    mx /= len;
    my /= len;
    player.x = clamp(player.x + mx * player.speed, 8, IW - 8);
    player.y = clamp(player.y + my * player.speed, 8, IH - 8);
  }

  // wave spawn logic
  state.spawnTimer += dtMs;
  const maxMobsOnScreen = Math.min(7, 3 + Math.floor(state.wave / 2));

  if (
    state.spawnTimer >= state.spawnInterval &&
    state.mobsSpawned < state.mobsToSpawn &&
    state.mobs.length < maxMobsOnScreen
  ) {
    state.spawnTimer = 0;
    spawnMob();
  }

  // player auto shoot
  state.playerShootTimer += dtMs;
  if (state.playerShootTimer >= player.fireMs) {
    const target = getNearestMobInRange();
    if (target) {
      state.playerShootTimer = 0;
      shoot(player.x, player.y, target.x, target.y, 2.4, player.dmg, "player");
    }
  }

  // mob move + shoot
  for (const m of state.mobs) {
    const dx = player.x - m.x;
    const dy = player.y - m.y;
    const len = Math.hypot(dx, dy) || 1;

    m.x += (dx / len) * m.speed;
    m.y += (dy / len) * m.speed;

    m.shootTimer += dtMs;
    if (m.shootTimer >= m.shootMs) {
      m.shootTimer = 0;
      mobFire(m);
    }
  }

  // bullets move
  for (const b of state.bullets) {
    b.x += b.vx;
    b.y += b.vy;
  }

  // collisions
  for (const b of state.bullets) {
    if (b.dead) continue;

    if (b.owner === "mob") {
      const d2 = dist2(b.x, b.y, player.x, player.y);
      const rr = (b.r + player.r) * (b.r + player.r);

      if (d2 <= rr) {
        player.hp -= b.dmg;
        b.dead = true;

        if (player.hp <= 0) {
          player.hp = 0;
          gameOver();
        }
      }
    } else {
      for (const m of state.mobs) {
        if (m.dead) continue;

        const d2 = dist2(b.x, b.y, m.x, m.y);
        const rr = (b.r + m.r) * (b.r + m.r);

        if (d2 <= rr) {
          m.hp -= b.dmg;

          if (!b.pierce) {
            b.dead = true;
          }

          if (m.hp <= 0) {
            m.dead = true;
            state.score += m.isTank ? 30 : 10;
            state.mobsKilledThisWave += 1;
            spawnGem(m.x, m.y, m.isTank ? 3 : 1);
          }

          if (!b.pierce) break;
        }
      }
    }
  }

  // gems magnet + pickup
  for (const g of state.gemsDrops) {
    const dx = player.x - g.x;
    const dy = player.y - g.y;
    const d = Math.hypot(dx, dy) || 1;

    if (d <= player.gemMagnetRadius) {
      g.x += (dx / d) * player.gemMagnetSpeed;
      g.y += (dy / d) * player.gemMagnetSpeed;
    }

    if (d <= player.gemPickupRadius) {
      state.gems += g.value;
      g.dead = true;
    }
  }

  // cleanup
  state.bullets = state.bullets.filter(
    b => !b.dead && b.x > -20 && b.x < IW + 20 && b.y > -20 && b.y < IH + 20
  );
  state.mobs = state.mobs.filter(m => !m.dead);
  state.gemsDrops = state.gemsDrops.filter(g => !g.dead);

  // wave clear -> go to upgrade route
  if (
    state.mobsSpawned >= state.mobsToSpawn &&
    state.mobs.length === 0 &&
    state.gemsDrops.length === 0
  ) {
    completeWave();
  }
}

function draw() {
  octx.fillStyle = "#070712";
  octx.fillRect(0, 0, IW, IH);

  octx.strokeStyle = "#23233a";
  octx.strokeRect(4, 4, IW - 8, IH - 8);

  // gems
  for (const g of state.gemsDrops) {
    octx.fillStyle = "#38ff7a";
    octx.fillRect(g.x - 2, g.y - 2, 4, 4);
    octx.fillStyle = "#b8ffcb";
    octx.fillRect(g.x - 1, g.y - 1, 2, 2);
  }

  // mobs
  for (const m of state.mobs) {
    octx.fillStyle = m.isTank ? "#ff4d8d" : "#ff2b2b";
    octx.fillRect(m.x - m.r, m.y - m.r, m.r * 2, m.r * 2);
  }

  // bullets
  for (const b of state.bullets) {
    if (b.owner === "player") {
      octx.fillStyle = b.isCrit ? "#ffffff" : "#ffd34d";
    } else {
      octx.fillStyle = "#7aa7ff";
    }
    octx.fillRect(b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
  }

  // player
  octx.fillStyle = "#53f7ff";
  octx.fillRect(player.x - player.r, player.y - player.r, player.r * 2, player.r * 2);

  // HUD
  octx.fillStyle = "#ffffff";
  octx.font = "8px monospace";
  octx.fillText(`HP: ${player.hp}/${player.hpMax}`, 8, 12);
  octx.fillText(`GEMS: ${state.gems}`, 8, 22);
  octx.fillText(`WAVE: ${state.wave}`, 8, 32);
  octx.fillText(`SCORE: ${state.score}`, 8, 42);
  octx.fillText(`CRIT: ${Math.round(player.critChance * 100)}% x${player.critMult.toFixed(2)}`, 8, 52);

  const barW = 80;
  const barH = 6;
  const pct = player.hp / player.hpMax;
  octx.fillStyle = "#2a2a3f";
  octx.fillRect(60, 7, barW, barH);
  octx.fillStyle = "#ff3b3b";
  octx.fillRect(60, 7, Math.floor(barW * pct), barH);

  if (state.paused) {
    octx.fillStyle = "rgba(0,0,0,0.6)";
    octx.fillRect(0, 0, IW, IH);
    octx.fillStyle = "#ffffff";
    octx.fillText("PAUSED (P)", IW / 2 - 28, IH / 2);
  }

  if (state.over) {
    octx.fillStyle = "rgba(0,0,0,0.7)";
    octx.fillRect(0, 0, IW, IH);
    octx.fillStyle = "#ffffff";
    octx.fillText("GAME OVER", IW / 2 - 32, IH / 2 - 10);
    octx.fillText("Sending score...", IW / 2 - 44, IH / 2 + 4);
    octx.fillText("Press R to restart", IW / 2 - 52, IH / 2 + 18);
  }

  blit();
}

// ===== Wave complete -> POST to Flask -> redirect =====
let waveSent = false;

async function completeWave() {
  if (waveSent) return;
  waveSent = true;

  try {
    const res = await fetch("/api/wave_complete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        score: state.score,
        wave: state.wave,
        gems: state.gems
      })
    });

    const data = await res.json();

    if (data.ok) {
      window.location.href = "/upgrade";
    }
  } catch (e) {
    console.warn("Failed to complete wave:", e);
  }
}

// ===== Game over -> POST to Flask =====
let sent = false;

async function gameOver() {
  state.over = true;
  if (sent) return;
  sent = true;

  try {
    await fetch("/api/run_end", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        score: state.score,
        wave: state.wave,
        gems: state.gems
      })
    });
  } catch (e) {
    console.warn("Failed to send run:", e);
  }
}

// ===== Main loop =====
function loop(now) {
  const dt = now - state.lastTime;
  state.lastTime = now;

  update(dt);
  draw();

  requestAnimationFrame(loop);
}

resetRun();
requestAnimationFrame(loop);
