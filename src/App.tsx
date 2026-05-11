// @ts-nocheck
// Endless 2.5D dungeon crawler — Vampire-Survivors-style auto-attack RPG.
// World coords are infinite; the camera smoothly follows the player. Tiles
// render only what's currently visible. Enemies spawn around the screen
// margin and chase the player on a logical 2D plane; render goes through a
// trapezoidal projection (proj) for depth.

import { useEffect, useRef, useState } from 'react';
import { loadData, saveData } from './storage';
import { haptic } from './haptics';
import { sfx, startMusic, stopMusic, resumeAudio } from './dungeonAudio';
import { ArcadeButton } from './ArcadeUi';

// ── Hero sprite atlas — 3 painted idle frames; walk animation is purely
// procedural (bob + sway + scale pulse) so we never see frame-to-frame
// character drift from AI-generated walk frames.
import heroIdleS from './assets/sprites/dungeon/hero/idle_S.png';
import heroIdleE from './assets/sprites/dungeon/hero/idle_E.png';
import heroIdleN from './assets/sprites/dungeon/hero/idle_N.png';

import skelIdleS from './assets/sprites/dungeon/skeleton/idle_S.png';
import skelIdleE from './assets/sprites/dungeon/skeleton/idle_E.png';
import skelIdleN from './assets/sprites/dungeon/skeleton/idle_N.png';
import wraithIdleS from './assets/sprites/dungeon/wraith/idle_S.png';
import wraithIdleE from './assets/sprites/dungeon/wraith/idle_E.png';
import wraithIdleN from './assets/sprites/dungeon/wraith/idle_N.png';
import bruteIdleS from './assets/sprites/dungeon/brute/idle_S.png';
import bruteIdleE from './assets/sprites/dungeon/brute/idle_E.png';
import bruteIdleN from './assets/sprites/dungeon/brute/idle_N.png';
import wallTopUrl from './assets/sprites/dungeon/walls/stone_top.png';
import wallSideUrl from './assets/sprites/dungeon/walls/stone_side.png';

// Painted wall textures — loaded once, drawWall fills its top/side quads
// with these as repeating patterns. Falls back to canvas-primitive gradient
// until the images resolve.
const WALL_TEX: { top: HTMLImageElement | null; side: HTMLImageElement | null } = { top: null, side: null };
{
  const a = new Image();
  a.onload = () => { WALL_TEX.top = a; };
  a.src = wallTopUrl;
  const b = new Image();
  b.onload = () => { WALL_TEX.side = b; };
  b.src = wallSideUrl;
}

type Dir3 = 'S' | 'E' | 'N';
type EnemyKey = 'skeleton' | 'wraith' | 'brute';
const HERO_SPRITES: { idle: Record<Dir3, HTMLImageElement | null> } = {
  idle: { S: null, E: null, N: null },
};
const ENEMY_SPRITES: Record<EnemyKey, { idle: Record<Dir3, HTMLImageElement | null> }> = {
  skeleton: { idle: { S: null, E: null, N: null } },
  wraith:   { idle: { S: null, E: null, N: null } },
  brute:    { idle: { S: null, E: null, N: null } },
};
let heroSpritesReady = false;

{
  const loadInto = (url: string, set: (img: HTMLImageElement) => void) => {
    const img = new Image();
    img.onload = () => set(img);
    img.src = url;
  };
  let pending = 3 + 9;
  const done = () => { if (--pending === 0) heroSpritesReady = true; };
  loadInto(heroIdleS, img => { HERO_SPRITES.idle.S = img; done(); });
  loadInto(heroIdleE, img => { HERO_SPRITES.idle.E = img; done(); });
  loadInto(heroIdleN, img => { HERO_SPRITES.idle.N = img; done(); });
  loadInto(skelIdleS,   img => { ENEMY_SPRITES.skeleton.idle.S = img; done(); });
  loadInto(skelIdleE,   img => { ENEMY_SPRITES.skeleton.idle.E = img; done(); });
  loadInto(skelIdleN,   img => { ENEMY_SPRITES.skeleton.idle.N = img; done(); });
  loadInto(wraithIdleS, img => { ENEMY_SPRITES.wraith.idle.S   = img; done(); });
  loadInto(wraithIdleE, img => { ENEMY_SPRITES.wraith.idle.E   = img; done(); });
  loadInto(wraithIdleN, img => { ENEMY_SPRITES.wraith.idle.N   = img; done(); });
  loadInto(bruteIdleS,  img => { ENEMY_SPRITES.brute.idle.S    = img; done(); });
  loadInto(bruteIdleE,  img => { ENEMY_SPRITES.brute.idle.E    = img; done(); });
  loadInto(bruteIdleN,  img => { ENEMY_SPRITES.brute.idle.N    = img; done(); });
}

// ── Types ────────────────────────────────────────────────────────────────
type Enemy = {
  x: number; y: number; vx: number; vy: number;
  hp: number; maxHp: number; r: number;
  type: 'skeleton' | 'wraith' | 'brute';
  alive: boolean;
  contactCd: number;
  knockX: number;            // exponentially-decaying impulse from slash hits
  knockY: number;
};
type Slash = {
  x: number; y: number;           // origin (player feet at swing time)
  angle: number;                  // centre angle of the arc (radians)
  arc: number;                    // total angular width of the swing
  range: number;                  // max reach
  startedAt: number;              // ms
  duration: number;               // ms
  dmg: number;
  hits: Set<Enemy>;               // each enemy can only be hit once per slash
};
type FloatingText = {
  x: number; y: number; vy: number;
  life: number; maxLife: number;
  text: string; color: string; fontSize: number;
};
type Particle = { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; color: string; size: number };
type Pickup = { x: number; y: number; type: 'gold' | 'gem' | 'hp'; value: number };
type Torch = { x: number; y: number };

// ── Per-run modifiers — picked on level-up, multiplied into every
// gameplay value at use-time so upgrades stack cleanly.
type Mods = {
  dmgMul: number;
  attackSpeedMul: number;
  rangeMul: number;
  arcMul: number;
  speedMul: number;
  maxHpBonus: number;
  hpRegen: number;             // hp / sec passive
  critBonus: number;           // additive crit chance
  knockMul: number;
  magnetBonus: number;         // logical units added to base magnet
  goldMul: number;
  xpMul: number;
};
type Upgrade = {
  id: string;
  name: string;
  desc: string;
  rarity: 'common' | 'rare' | 'epic';
  max: number;
  apply: (m: Mods) => void;
};
const UPGRADES: Upgrade[] = [
  { id: 'sharp',    name: 'SHARP EDGE',    desc: '+30% slash damage',         rarity: 'common', max: 5, apply: m => { m.dmgMul *= 1.30; } },
  { id: 'quick',    name: 'QUICK BLADE',   desc: '+20% attack speed',         rarity: 'common', max: 5, apply: m => { m.attackSpeedMul *= 1.20; } },
  { id: 'reach',    name: 'LONG REACH',    desc: '+15% slash range',          rarity: 'common', max: 3, apply: m => { m.rangeMul *= 1.15; } },
  { id: 'wide',     name: 'WIDE ARC',      desc: '+15% slash width',          rarity: 'rare',   max: 3, apply: m => { m.arcMul *= 1.15; } },
  { id: 'swift',    name: 'SWIFT STEP',    desc: '+15% move speed',           rarity: 'common', max: 4, apply: m => { m.speedMul *= 1.15; } },
  { id: 'hardy',    name: 'HARDY',         desc: '+25 max HP, full heal',     rarity: 'common', max: 5, apply: m => { m.maxHpBonus += 25; } },
  { id: 'regen',    name: 'REGENERATION',  desc: '+1 HP / sec',               rarity: 'rare',   max: 5, apply: m => { m.hpRegen += 1; } },
  { id: 'precision',name: 'PRECISION',     desc: '+10% crit chance',          rarity: 'rare',   max: 5, apply: m => { m.critBonus += 0.10; } },
  { id: 'crushing', name: 'CRUSHING BLOW', desc: '+50% knockback force',      rarity: 'common', max: 3, apply: m => { m.knockMul *= 1.50; } },
  { id: 'magnet',   name: 'GOLDLUST',      desc: '+50 pickup range',          rarity: 'common', max: 3, apply: m => { m.magnetBonus += 50; } },
  { id: 'greedy',   name: 'GREEDY',        desc: '+25% gold value',           rarity: 'common', max: 4, apply: m => { m.goldMul *= 1.25; } },
  { id: 'scholar',  name: 'SCHOLAR',       desc: '+25% XP gain',              rarity: 'rare',   max: 4, apply: m => { m.xpMul *= 1.25; } },
  { id: 'pierce',   name: 'CLEAVING',      desc: 'Slash hits +60% wider arc', rarity: 'epic',   max: 1, apply: m => { m.arcMul *= 1.60; } },
  { id: 'frenzy',   name: 'FRENZY',        desc: 'Attack speed doubles',      rarity: 'epic',   max: 1, apply: m => { m.attackSpeedMul *= 2.0; } },
];
const initialMods = (): Mods => ({
  dmgMul: 1, attackSpeedMul: 1, rangeMul: 1, arcMul: 1, speedMul: 1,
  maxHpBonus: 0, hpRegen: 0, critBonus: 0, knockMul: 1, magnetBonus: 0,
  goldMul: 1, xpMul: 1,
});
const pickThree = (taken: Record<string, number>): Upgrade[] => {
  // Filter out maxed upgrades; sample 3 weighted by rarity (common>rare>epic).
  const pool = UPGRADES.filter(u => (taken[u.id] || 0) < u.max);
  const weights: Record<Upgrade['rarity'], number> = { common: 1.0, rare: 0.5, epic: 0.18 };
  const out: Upgrade[] = [];
  const avail = [...pool];
  while (out.length < 3 && avail.length > 0) {
    const total = avail.reduce((s, u) => s + weights[u.rarity], 0);
    let r = Math.random() * total;
    let idx = 0;
    for (; idx < avail.length; idx++) {
      r -= weights[avail[idx].rarity];
      if (r <= 0) break;
    }
    out.push(avail.splice(Math.min(idx, avail.length - 1), 1)[0]);
  }
  return out;
};

// A wall is an axis-aligned rectangle in world coordinates. WALL_HEIGHT is
// the simulated vertical thickness for the 3D-ish render — the top face is
// drawn at the rect itself, the side face is drawn just below.
type Wall = { x: number; y: number; w: number; h: number };
const WALL_HEIGHT = 28;

// Procedural dungeon: a graph of rooms connected by corridors. The Wall list
// is computed from the boundary of (rooms ∪ corridors). The Set of floor
// tiles is used for spawn validation and floor rendering.
type RoomType = 'start' | 'combat' | 'treasure' | 'shrine' | 'shop' | 'boss';
type Room = {
  x: number; y: number; w: number; h: number;
  type: RoomType;
  cleared: boolean;
};
type Corridor = { x: number; y: number; w: number; h: number };
type DungeonMap = {
  rooms: Room[];
  corridors: Corridor[];
  walls: Wall[];
  floorTiles: Set<string>;    // "tx,ty" of every tile inside a room/corridor
};

// ── Constants ────────────────────────────────────────────────────────────
const PLAYER_R = 16;
const PLAYER_SPEED = 190;
const PLAYER_MAX_HP = 100;
// Melee sword combat — wide arc swung in front of the hero on cooldown.
const SLASH_RANGE = 78;             // logical world units of reach
const SLASH_ARC = Math.PI * 0.72;   // ~130° sweep
const SLASH_DURATION_MS = 220;
const SLASH_INTERVAL = 0.42;        // sec between swings
const TILE = 110;                    // world pixels per dungeon tile
const TORCH_RADIUS = 220;            // pixels of torch light
const ENEMY_SPAWN_DIST = 380;        // world distance from player to spawn at
const ENEMY_DESPAWN_DIST = 700;      // far enemies are culled

// Perspective — same idea as Striker Arena, gentler factor.
// Drop horizontal X-compression so the floor (which is projected) aligns
// pixel-perfectly with the walls (which are axis-aligned). 2.5D depth
// still comes from PROJ_*_SCALE: actors grow + shrink with screen-Y,
// shadows stretch, atmosphere fades — just no trapezoidal floor.
const PROJ_TOP_FACTOR = 1.0;
const PROJ_TOP_SCALE  = 0.78;
const PROJ_BOT_SCALE  = 1.18;
function proj(sx: number, sy: number, w: number, h: number) {
  const yn = Math.max(0, Math.min(1, sy / h));
  const xFactor = PROJ_TOP_FACTOR + (1 - PROJ_TOP_FACTOR) * yn;
  const scale = PROJ_TOP_SCALE + (PROJ_BOT_SCALE - PROJ_TOP_SCALE) * yn;
  return {
    sx: w / 2 + (sx - w / 2) * xFactor,
    sy,
    scale,
  };
}

// ── Procedural dungeon generator ─────────────────────────────────────────
// Builds a graph of rooms connected by L-shaped corridors. Floor tiles
// (inside any room or corridor) are stored in a Set; walls are derived by
// finding interior tiles whose neighbours are exterior. CHUNK is still used
// as the spatial-hash bucket size for wall collision queries.
const CHUNK = TILE * 6;            // ~660 world units per chunk bucket
const WALL_THICK = 36;             // wall thickness for collision + render

function hash2(x: number, y: number, salt = 0) {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (salt | 0) * 2147483647;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 0xFFFFFFFF;
}

function rectsOverlap(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, margin = 0) {
  return a.x < b.x + b.w + margin && a.x + a.w + margin > b.x &&
         a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;
}

// Grid-based dungeon: world is divided into CELL_TILES × CELL_TILES super-
// cells. Each cell hosts at most one centred odd-tile room (size chosen by
// roomType). Corridors are CORRIDOR_TILES wide and route through the empty
// border between rooms.
const CELL_TILES = 13;                       // tiles per cell side
const CORRIDOR_TILES = 2;                    // tiles wide for corridors
const ROOM_SIZE_BY_TYPE: Record<RoomType, number> = {
  start:    7,
  combat:   7,
  treasure: 5,
  shrine:   5,
  shop:     5,
  boss:     9,
};

// One generation attempt. Returns null if the attempt fails any of the
// validation checks below. The wrapper retries until it gets a valid map
// or hits the retry cap (then ships the last attempt regardless).
function tryGenerateDungeon(): DungeonMap | null {
  type CellKey = string;
  type CellNode = { cx: number; cy: number; roomType: RoomType };
  const cells = new Map<CellKey, CellNode>();
  const connections = new Set<string>();
  const cellKey = (cx: number, cy: number) => `${cx},${cy}`;
  const connKey = (a: CellNode, b: CellNode) => {
    const k1 = cellKey(a.cx, a.cy);
    const k2 = cellKey(b.cx, b.cy);
    return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
  };

  // ── Step 1: pick a connected set of cells via random-walk expansion ───
  cells.set(cellKey(0, 0), { cx: 0, cy: 0, roomType: 'start' });
  const GRID_RADIUS = 2;     // 5×5 grid → up to 25 candidate cells
  const TARGET_CELLS = 13;
  let safety = 0;
  while (cells.size < TARGET_CELLS && safety++ < 800) {
    const list = [...cells.values()];
    const parent = list[Math.floor(Math.random() * list.length)];
    const dirs = [
      { cx: 1, cy: 0 }, { cx: -1, cy: 0 },
      { cx: 0, cy: 1 }, { cx: 0, cy: -1 },
    ].sort(() => Math.random() - 0.5);
    for (const dir of dirs) {
      const nx = parent.cx + dir.cx, ny = parent.cy + dir.cy;
      if (Math.abs(nx) > GRID_RADIUS || Math.abs(ny) > GRID_RADIUS) continue;
      if (cells.has(cellKey(nx, ny))) continue;
      const newCell: CellNode = { cx: nx, cy: ny, roomType: 'combat' };
      cells.set(cellKey(nx, ny), newCell);
      connections.add(connKey(parent, newCell));
      break;
    }
  }

  // ── Step 2: add a few loops (~30% per neighbour pair) ───────────────
  for (const cell of cells.values()) {
    for (const dir of [{ cx: 1, cy: 0 }, { cx: 0, cy: 1 }]) {
      const neighbour = cells.get(cellKey(cell.cx + dir.cx, cell.cy + dir.cy));
      if (!neighbour) continue;
      const ck = connKey(cell, neighbour);
      if (connections.has(ck)) continue;
      if (Math.random() < 0.3) connections.add(ck);
    }
  }

  // ── Step 3: assign room types ─────────────────────────────────────────
  let farthest: CellNode | null = null;
  let fd = 0;
  for (const cell of cells.values()) {
    if (cell.roomType === 'start') continue;
    const d = cell.cx * cell.cx + cell.cy * cell.cy;
    if (d > fd) { fd = d; farthest = cell; }
  }
  if (farthest) farthest.roomType = 'boss';
  const combatCells = [...cells.values()].filter(c => c.roomType === 'combat');
  combatCells.sort(() => Math.random() - 0.5);
  for (let i = 0; i < Math.min(2, combatCells.length); i++) combatCells[i].roomType = 'treasure';
  for (let i = 2; i < Math.min(4, combatCells.length); i++) combatCells[i].roomType = 'shrine';

  // ── Step 4: materialise rooms — each cell hosts a centred room ─────
  const rooms: Room[] = [];
  const cellToRoom = new Map<string, Room>();
  const HALF_CELL = Math.floor(CELL_TILES / 2);
  for (const cell of cells.values()) {
    const sizeTiles = ROOM_SIZE_BY_TYPE[cell.roomType];
    const cellTileX = cell.cx * CELL_TILES - HALF_CELL;
    const cellTileY = cell.cy * CELL_TILES - HALF_CELL;
    // Centre an odd-tile room inside the odd-tile cell — both centres line up.
    const off = Math.floor((CELL_TILES - sizeTiles) / 2);
    const roomTileX = cellTileX + off;
    const roomTileY = cellTileY + off;
    const room: Room = {
      x: roomTileX * TILE,
      y: roomTileY * TILE,
      w: sizeTiles * TILE,
      h: sizeTiles * TILE,
      type: cell.roomType,
      cleared: cell.roomType === 'start',
    };
    rooms.push(room);
    cellToRoom.set(cellKey(cell.cx, cell.cy), room);
  }

  // ── Step 5: materialise corridors — connect adjacent cells through
  // their centre tracks with 2-tile-wide L-shaped passages ─────────────
  const corridors: Corridor[] = [];
  for (const ck of connections) {
    const [k1, k2] = ck.split('|');
    const r1 = cellToRoom.get(k1)!;
    const r2 = cellToRoom.get(k2)!;
    const c1x = r1.x + Math.floor(r1.w / TILE / 2) * TILE;
    const c1y = r1.y + Math.floor(r1.h / TILE / 2) * TILE;
    const c2x = r2.x + Math.floor(r2.w / TILE / 2) * TILE;
    const c2y = r2.y + Math.floor(r2.h / TILE / 2) * TILE;
    // Corridor's tile track sits at the room centre row/column. For an
    // even-tile corridor we offset by half so the centre line is centred.
    const W = CORRIDOR_TILES * TILE;
    const corridorYTrack = c1y - Math.floor(CORRIDOR_TILES / 2) * TILE;
    const corridorXTrack = c1x - Math.floor(CORRIDOR_TILES / 2) * TILE;
    const corridor2YTrack = c2y - Math.floor(CORRIDOR_TILES / 2) * TILE;
    const corridor2XTrack = c2x - Math.floor(CORRIDOR_TILES / 2) * TILE;
    const xMin = Math.min(c1x, c2x);
    const xMax = Math.max(c1x, c2x);
    const yMin = Math.min(c1y, c2y);
    const yMax = Math.max(c1y, c2y);
    if (Math.random() < 0.5) {
      corridors.push({ x: xMin, y: corridorYTrack, w: (xMax - xMin) + TILE, h: W });
      corridors.push({ x: corridor2XTrack, y: yMin, w: W, h: (yMax - yMin) + TILE });
    } else {
      corridors.push({ x: corridorXTrack, y: yMin, w: W, h: (yMax - yMin) + TILE });
      corridors.push({ x: xMin, y: corridor2YTrack, w: (xMax - xMin) + TILE, h: W });
    }
  }

  // Build the floor-tile set + derive boundary walls.
  const floorTiles = new Set<string>();
  const markRect = (x: number, y: number, w: number, h: number) => {
    const minTX = Math.floor(x / TILE);
    const maxTX = Math.ceil((x + w) / TILE);
    const minTY = Math.floor(y / TILE);
    const maxTY = Math.ceil((y + h) / TILE);
    for (let ty = minTY; ty < maxTY; ty++) {
      for (let tx = minTX; tx < maxTX; tx++) floorTiles.add(`${tx},${ty}`);
    }
  };
  for (const r of rooms) markRect(r.x, r.y, r.w, r.h);
  for (const c of corridors) markRect(c.x, c.y, c.w, c.h);

  // Build walls per tile-edge — for every floor tile with an exterior
  // neighbour, emit exactly one wall on that shared edge. No merging, no
  // RLE — mathematically the COMPLETE set of interior/exterior boundary
  // edges. Wall tile rects are 1 tile long; the world-anchored pattern
  // tiles continuously across adjacent rects so there are no visible seams.
  const walls: Wall[] = [];
  const T = WALL_THICK;
  const isFloor = (tx: number, ty: number) => floorTiles.has(`${tx},${ty}`);
  for (const key of floorTiles) {
    const [xs, ys] = key.split(',');
    const tx = +xs, ty = +ys;
    // North edge — exterior tile above.
    if (!isFloor(tx, ty - 1)) {
      walls.push({ x: tx * TILE, y: ty * TILE - T / 2, w: TILE, h: T });
    }
    // South edge — exterior tile below.
    if (!isFloor(tx, ty + 1)) {
      walls.push({ x: tx * TILE, y: (ty + 1) * TILE - T / 2, w: TILE, h: T });
    }
    // West edge.
    if (!isFloor(tx - 1, ty)) {
      walls.push({ x: tx * TILE - T / 2, y: ty * TILE, w: T, h: TILE });
    }
    // East edge.
    if (!isFloor(tx + 1, ty)) {
      walls.push({ x: (tx + 1) * TILE - T / 2, y: ty * TILE, w: T, h: TILE });
    }
  }

  const map: DungeonMap = { rooms, corridors, walls, floorTiles };
  return validateDungeon(map) ? map : null;
}

// Validation gate — runs cheap structural checks on a candidate map and
// rejects it if anything is off. Cheaper than catching bad layouts in
// playtest.
function validateDungeon(map: DungeonMap): boolean {
  // 1) Every room must be reachable from the start via the floor tile set.
  const startRoom = map.rooms.find(r => r.type === 'start');
  if (!startRoom) return false;
  const startTileX = Math.floor((startRoom.x + startRoom.w / 2) / TILE);
  const startTileY = Math.floor((startRoom.y + startRoom.h / 2) / TILE);
  if (!map.floorTiles.has(`${startTileX},${startTileY}`)) return false;
  const visited = new Set<string>();
  const queue = [`${startTileX},${startTileY}`];
  visited.add(queue[0]);
  while (queue.length) {
    const key = queue.pop()!;
    const [tx, ty] = key.split(',').map(Number);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nk = `${tx + dx},${ty + dy}`;
      if (visited.has(nk) || !map.floorTiles.has(nk)) continue;
      visited.add(nk); queue.push(nk);
    }
  }
  if (visited.size !== map.floorTiles.size) return false;       // floor not fully connected
  // Each room must contain at least one visited tile, ie. be reachable.
  for (const r of map.rooms) {
    const ctx = Math.floor((r.x + r.w / 2) / TILE);
    const cty = Math.floor((r.y + r.h / 2) / TILE);
    if (!visited.has(`${ctx},${cty}`)) return false;
  }
  // 2) No room may overlap another room (defence in depth — grid placement
  // already should prevent this but the validator is the safety net).
  for (let i = 0; i < map.rooms.length; i++) {
    for (let j = i + 1; j < map.rooms.length; j++) {
      const a = map.rooms[i], b = map.rooms[j];
      if (a.x < b.x + b.w && a.x + a.w > b.x &&
          a.y < b.y + b.h && a.y + a.h > b.y) return false;
    }
  }
  // 3) Every room must have at least one doorway (an exterior-bound tile
  // along its perimeter that has a floor neighbour outside the room) AND
  // at least one wall segment on each of its four sides.
  for (const r of map.rooms) {
    const rxt = Math.floor(r.x / TILE);
    const ryt = Math.floor(r.y / TILE);
    const rwt = Math.floor(r.w / TILE);
    const rht = Math.floor(r.h / TILE);
    const checkSide = (side: 'N' | 'S' | 'W' | 'E'): { doorway: boolean; wallTiles: number } => {
      let doorway = false;
      let wallTiles = 0;
      const cells: Array<{ ix: number; iy: number; ex: number; ey: number }> = [];
      if (side === 'N') for (let i = 0; i < rwt; i++) cells.push({ ix: rxt + i, iy: ryt,         ex: rxt + i, ey: ryt - 1 });
      if (side === 'S') for (let i = 0; i < rwt; i++) cells.push({ ix: rxt + i, iy: ryt + rht-1, ex: rxt + i, ey: ryt + rht });
      if (side === 'W') for (let i = 0; i < rht; i++) cells.push({ ix: rxt,         iy: ryt + i, ex: rxt - 1, ey: ryt + i });
      if (side === 'E') for (let i = 0; i < rht; i++) cells.push({ ix: rxt + rwt-1, iy: ryt + i, ex: rxt + rwt, ey: ryt + i });
      for (const c of cells) {
        if (!map.floorTiles.has(`${c.ix},${c.iy}`)) continue;
        if (map.floorTiles.has(`${c.ex},${c.ey}`)) doorway = true;
        else wallTiles++;
      }
      return { doorway, wallTiles };
    };
    const sides: Array<'N' | 'S' | 'W' | 'E'> = ['N', 'S', 'W', 'E'];
    let anyDoorway = false;
    for (const s of sides) {
      const { doorway, wallTiles } = checkSide(s);
      if (doorway) anyDoorway = true;
      if (wallTiles === 0) return false;       // an entire side has no wall — fatal
    }
    if (r.type !== 'start' && !anyDoorway) return false;   // isolated non-start room
  }
  return true;
}

function generateDungeon(): DungeonMap {
  // Retry until validation passes; fall back to last attempt after the cap.
  let last: DungeonMap | null = null;
  for (let i = 0; i < 40; i++) {
    const m = tryGenerateDungeon();
    if (m) return m;
    last = last;       // keep linter happy
  }
  // Final attempt — accept whatever we get rather than crash.
  return tryGenerateDungeon() ?? makeFallbackDungeon();
}

// Single small room fallback — used only if every random attempt fails,
// which should be impossible in practice but keeps the runtime alive.
function makeFallbackDungeon(): DungeonMap {
  const r: Room = { x: -TILE * 3, y: -TILE * 3, w: TILE * 7, h: TILE * 7, type: 'start', cleared: true };
  const floorTiles = new Set<string>();
  for (let ty = -3; ty < 4; ty++) for (let tx = -3; tx < 4; tx++) floorTiles.add(`${tx},${ty}`);
  const walls: Wall[] = [];
  const T = WALL_THICK;
  walls.push({ x: r.x - T / 2, y: r.y - T / 2, w: r.w + T, h: T });
  walls.push({ x: r.x - T / 2, y: r.y + r.h - T / 2, w: r.w + T, h: T });
  walls.push({ x: r.x - T / 2, y: r.y - T / 2, w: T, h: r.h + T });
  walls.push({ x: r.x + r.w - T / 2, y: r.y - T / 2, w: T, h: r.h + T });
  return { rooms: [r], corridors: [], walls, floorTiles };
}

// Spatial hash of walls into chunks, computed once per dungeon. getNearbyWalls
// still queries a 3×3 chunk neighbourhood around an actor for collision.
let DUNGEON: DungeonMap | null = null;
const wallsByChunk = new Map<string, Wall[]>();
function setDungeon(d: DungeonMap) {
  DUNGEON = d;
  wallsByChunk.clear();
  for (const w of d.walls) {
    const minCX = Math.floor(w.x / CHUNK);
    const maxCX = Math.floor((w.x + w.w) / CHUNK);
    const minCY = Math.floor(w.y / CHUNK);
    const maxCY = Math.floor((w.y + w.h) / CHUNK);
    for (let cy = minCY; cy <= maxCY; cy++) {
      for (let cx = minCX; cx <= maxCX; cx++) {
        const key = `${cx},${cy}`;
        let list = wallsByChunk.get(key);
        if (!list) { list = []; wallsByChunk.set(key, list); }
        list.push(w);
      }
    }
  }
}
function pointInFloor(wx: number, wy: number): boolean {
  if (!DUNGEON) return false;
  const tx = Math.floor(wx / TILE);
  const ty = Math.floor(wy / TILE);
  return DUNGEON.floorTiles.has(`${tx},${ty}`);
}

// Legacy chunk-based wall generator — replaced by the procedural dungeon
// generator above. Kept here as a no-op so other call sites compile while
// the rename rolls through.
function generateChunkWallsLEGACY(cx: number, cy: number): Wall[] {
  const ox = cx * CHUNK;
  const oy = cy * CHUNK;
  const r = hash2(cx, cy, 1);
  const walls: Wall[] = [];
  if (cx === 0 && cy === 0) return walls;

  // Labyrinth bias: tight maze most of the time, with occasional open
  // chambers + scattered rubble + pillars for variety. Layout split:
  //   10% open  | 20% rubble  | 12% four-pillar  | 30% enclosed chamber
  //   28% maze-corridor (new)
  if (r < 0.10) {
    return walls;
  } else if (r < 0.30) {
    // Rubble: 1-3 short wall segments at random orientations and positions.
    const n = 1 + Math.floor(hash2(cx, cy, 2) * 3);
    for (let i = 0; i < n; i++) {
      const sub = hash2(cx, cy, 10 + i);
      const horizontal = sub > 0.5;
      const segLen = TILE * (1.5 + hash2(cx, cy, 20 + i) * 2.5);
      const px = ox + TILE * 1 + hash2(cx, cy, 30 + i) * (CHUNK - TILE * 2 - segLen);
      const py = oy + TILE * 1 + hash2(cx, cy, 40 + i) * (CHUNK - TILE * 2 - segLen);
      if (horizontal) walls.push({ x: px, y: py, w: segLen, h: WALL_THICK });
      else walls.push({ x: px, y: py, w: WALL_THICK, h: segLen });
    }
  } else if (r < 0.42) {
    // Four pillars near the corners — ruined hall.
    const pillarSize = WALL_THICK + 6;
    const inset = TILE * 1.5;
    walls.push({ x: ox + inset, y: oy + inset, w: pillarSize, h: pillarSize });
    walls.push({ x: ox + CHUNK - inset - pillarSize, y: oy + inset, w: pillarSize, h: pillarSize });
    walls.push({ x: ox + inset, y: oy + CHUNK - inset - pillarSize, w: pillarSize, h: pillarSize });
    walls.push({ x: ox + CHUNK - inset - pillarSize, y: oy + CHUNK - inset - pillarSize, w: pillarSize, h: pillarSize });
  } else if (r < 0.72) {
    // Enclosed chamber — walls on all four sides with two doorway openings.
    // Doors are 2.5 tiles wide; their sides are determined by chunk hash so
    // adjacent chunks can stay traversable.
    const door = TILE * 2.5;
    const innerInset = TILE * 0.6;
    const x0 = ox + innerInset;
    const y0 = oy + innerInset;
    const x1 = ox + CHUNK - innerInset;
    const y1 = oy + CHUNK - innerInset;
    const chamberW = x1 - x0;
    const chamberH = y1 - y0;
    // Pick two sides for doors (out of 4) using hash bits.
    const sideHash = hash2(cx, cy, 7);
    // Each side: gets a door if (sideHash >> i) & 1 OR forced to 2 doors.
    const sides = [0, 1, 2, 3]; // N, E, S, W
    sides.sort((a, b) => hash2(cx, cy, 100 + a) - hash2(cx, cy, 100 + b));
    void sideHash;
    const doorSides = new Set([sides[0], sides[1]]);

    // North wall (top).
    const nDoorX = x0 + (chamberW - door) * hash2(cx, cy, 50);
    if (doorSides.has(0)) {
      walls.push({ x: x0, y: y0, w: nDoorX - x0, h: WALL_THICK });
      walls.push({ x: nDoorX + door, y: y0, w: x1 - (nDoorX + door), h: WALL_THICK });
    } else {
      walls.push({ x: x0, y: y0, w: chamberW, h: WALL_THICK });
    }
    // South wall (bottom).
    const sDoorX = x0 + (chamberW - door) * hash2(cx, cy, 51);
    if (doorSides.has(2)) {
      walls.push({ x: x0, y: y1 - WALL_THICK, w: sDoorX - x0, h: WALL_THICK });
      walls.push({ x: sDoorX + door, y: y1 - WALL_THICK, w: x1 - (sDoorX + door), h: WALL_THICK });
    } else {
      walls.push({ x: x0, y: y1 - WALL_THICK, w: chamberW, h: WALL_THICK });
    }
    // West wall (left).
    const wDoorY = y0 + (chamberH - door) * hash2(cx, cy, 52);
    if (doorSides.has(3)) {
      walls.push({ x: x0, y: y0, w: WALL_THICK, h: wDoorY - y0 });
      walls.push({ x: x0, y: wDoorY + door, w: WALL_THICK, h: y1 - (wDoorY + door) });
    } else {
      walls.push({ x: x0, y: y0, w: WALL_THICK, h: chamberH });
    }
    // East wall (right).
    const eDoorY = y0 + (chamberH - door) * hash2(cx, cy, 53);
    if (doorSides.has(1)) {
      walls.push({ x: x1 - WALL_THICK, y: y0, w: WALL_THICK, h: eDoorY - y0 });
      walls.push({ x: x1 - WALL_THICK, y: eDoorY + door, w: WALL_THICK, h: y1 - (eDoorY + door) });
    } else {
      walls.push({ x: x1 - WALL_THICK, y: y0, w: WALL_THICK, h: chamberH });
    }
  } else {
    // Maze corridor — 2×2 sub-cell grid with walls between sub-cells,
    // gaps punched at deterministic positions to keep it traversable.
    // Each chunk gets 4 quadrants separated by an H + V "+" axis with
    // 2-tile-wide doorway gaps where the chunk's hash says so.
    const halfX = ox + CHUNK / 2 - WALL_THICK / 2;
    const halfY = oy + CHUNK / 2 - WALL_THICK / 2;
    const door = TILE * 2.2;
    // Horizontal divider — full chunk width, with a doorway opening.
    const hOpening = hash2(cx, cy, 60);
    const hDoorX = ox + door / 2 + (CHUNK - door * 2) * hOpening;
    walls.push({ x: ox,                 y: halfY, w: hDoorX - ox,                   h: WALL_THICK });
    walls.push({ x: hDoorX + door,      y: halfY, w: (ox + CHUNK) - (hDoorX + door), h: WALL_THICK });
    // Vertical divider — full chunk height, with a doorway opening.
    const vOpening = hash2(cx, cy, 61);
    const vDoorY = oy + door / 2 + (CHUNK - door * 2) * vOpening;
    walls.push({ x: halfX, y: oy,                 w: WALL_THICK, h: vDoorY - oy });
    walls.push({ x: halfX, y: vDoorY + door,      w: WALL_THICK, h: (oy + CHUNK) - (vDoorY + door) });
    // 30% chance: drop an extra dead-end stub inside one quadrant.
    if (hash2(cx, cy, 62) > 0.7) {
      const qx = hash2(cx, cy, 63) > 0.5 ? ox + TILE : ox + CHUNK - TILE * 2.5;
      const qy = hash2(cx, cy, 64) > 0.5 ? oy + TILE : oy + CHUNK - TILE * 2.5;
      walls.push({ x: qx, y: qy, w: TILE * 1.5, h: WALL_THICK });
    }
  }
  return walls;
}

// Procedural-dungeon wall query — returns walls in the 3×3 chunk
// neighbourhood around a world point. wallsByChunk is populated once when
// the dungeon is generated; nothing is paged in/out.
function getNearbyWalls(wx: number, wy: number): Wall[] {
  const cx = Math.floor(wx / CHUNK);
  const cy = Math.floor(wy / CHUNK);
  const out: Wall[] = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const arr = wallsByChunk.get(`${cx + dx},${cy + dy}`);
      if (arr) out.push(...arr);
    }
  }
  return out;
}
function getAllVisibleWalls(camX: number, camY: number, halfW: number, halfH: number): Wall[] {
  const minCX = Math.floor((camX - halfW) / CHUNK);
  const maxCX = Math.floor((camX + halfW) / CHUNK);
  const minCY = Math.floor((camY - halfH) / CHUNK);
  const maxCY = Math.floor((camY + halfH) / CHUNK);
  const out: Wall[] = [];
  for (let cy = minCY; cy <= maxCY; cy++) {
    for (let cx = minCX; cx <= maxCX; cx++) {
      const arr = wallsByChunk.get(`${cx},${cy}`);
      if (arr) out.push(...arr);
    }
  }
  return out;
}

// Resolve circle vs axis-aligned-rect collisions by pushing the entity out
// along the smallest axis. Walks separately along X then Y so movement can
// slide along walls instead of getting stuck.
function resolveWallSlide(px: number, py: number, r: number, walls: Wall[]): { x: number; y: number } {
  let x = px, y = py;
  for (const w of walls) {
    const cx = Math.max(w.x, Math.min(x, w.x + w.w));
    const cy = Math.max(w.y, Math.min(y, w.y + w.h));
    const dx = x - cx, dy = y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 < r * r) {
      if (d2 < 1) {
        // Player centre is inside the wall — degenerate normal. Push out
        // along the wall's smallest-distance edge instead of relying on a
        // direction vector that would be (0, 0).
        const dxLeft  = x - w.x;
        const dxRight = (w.x + w.w) - x;
        const dyTop   = y - w.y;
        const dyBot   = (w.y + w.h) - y;
        const m = Math.min(dxLeft, dxRight, dyTop, dyBot);
        if (m === dxLeft)       x = w.x - r;
        else if (m === dxRight) x = w.x + w.w + r;
        else if (m === dyTop)   y = w.y - r;
        else                    y = w.y + w.h + r;
      } else {
        const d = Math.sqrt(d2);
        const overlap = r - d;
        x += (dx / d) * overlap;
        y += (dy / d) * overlap;
      }
    }
  }
  return { x, y };
}

// Bolt-vs-wall hit test — true if line segment from (ax, ay) to (bx, by)
// crosses any wall rect in the active chunks. Used to expire bolts on impact.
function boltHitsWall(ax: number, ay: number, bx: number, by: number, walls: Wall[]): boolean {
  // Cheap conservative test: sample a few points along the segment.
  for (let i = 0; i <= 4; i++) {
    const t = i / 4;
    const x = ax + (bx - ax) * t;
    const y = ay + (by - ay) * t;
    for (const w of walls) {
      if (x >= w.x && x <= w.x + w.w && y >= w.y && y <= w.y + w.h) return true;
    }
  }
  return false;
}

// Convert world coords → on-screen coords via camera, then projection.
function worldToScreen(wx: number, wy: number, cam: { x: number; y: number }, cw: number, ch: number) {
  const localX = wx - cam.x + cw / 2;
  const localY = wy - cam.y + ch / 2;
  return { localX, localY, ...proj(localX, localY, cw, ch) };
}

// ── Helpers ──────────────────────────────────────────────────────────────
const len = (x: number, y: number) => Math.hypot(x, y) || 1;

function spawnBurst(arr: Particle[], x: number, y: number, count: number, color: string) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = 80 + Math.random() * 180;
    arr.push({
      x, y,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      life: 0.4 + Math.random() * 0.3,
      maxLife: 0.7,
      color,
      size: 2 + Math.random() * 2,
    });
  }
}

function spawnFloatingText(arr: FloatingText[], x: number, y: number, text: string, color: string, fontSize = 11) {
  arr.push({
    x, y,
    vy: -28 - Math.random() * 14,
    life: 0.85, maxLife: 0.85,
    text, color, fontSize,
  });
}

// ── Tile / world rendering ───────────────────────────────────────────────
// Pseudo-random per-tile seed so the same tile always paints the same way.
function tileSeed(tx: number, ty: number) {
  return Math.abs(Math.sin(tx * 37.13 + ty * 91.27) * 1e4) % 1;
}

function drawDungeonFloor(ctx: CanvasRenderingContext2D, cam: { x: number; y: number }, w: number, h: number) {
  // We render a 2x grid of tiles around the camera. Each tile is a stone slab
  // with subtle noise + grout lines, projected through proj().
  // World tile coordinates around the camera.
  const halfW = w / 2 / PROJ_TOP_FACTOR + TILE; // expand for trapezoid
  const halfH = h / 2 + TILE;
  const minTX = Math.floor((cam.x - halfW) / TILE);
  const maxTX = Math.ceil((cam.x + halfW) / TILE);
  const minTY = Math.floor((cam.y - halfH) / TILE);
  const maxTY = Math.ceil((cam.y + halfH) / TILE);
  for (let ty = minTY; ty <= maxTY; ty++) {
    for (let tx = minTX; tx <= maxTX; tx++) {
      // Only paint floor tiles that are inside the dungeon — outside tiles
      // stay as the canvas backdrop (dark void) so rooms read as discrete
      // structures, not an infinite quarry.
      if (!DUNGEON || !DUNGEON.floorTiles.has(`${tx},${ty}`)) continue;
      const wx = tx * TILE;
      const wy = ty * TILE;
      const a = worldToScreen(wx, wy, cam, w, h);
      const b = worldToScreen(wx + TILE, wy, cam, w, h);
      const c = worldToScreen(wx + TILE, wy + TILE, cam, w, h);
      const d = worldToScreen(wx, wy + TILE, cam, w, h);
      if (a.sy > h + TILE || c.sy < -TILE) continue;

      const seed = tileSeed(tx, ty);
      // Stone base tone — slight per-tile variation for richness.
      const tone = 28 + Math.floor(seed * 14);
      const base = `rgb(${tone}, ${tone - 4}, ${tone + 2})`;
      ctx.fillStyle = base;
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.lineTo(c.sx, c.sy);
      ctx.lineTo(d.sx, d.sy);
      ctx.closePath();
      ctx.fill();
      // Highlight on the top-left edge — fakes ambient light.
      ctx.strokeStyle = `rgba(255,255,255,${0.05 + seed * 0.04})`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(d.sx, d.sy);
      ctx.stroke();
      // Grout shadow on the bottom-right edge.
      ctx.strokeStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.moveTo(b.sx, b.sy);
      ctx.lineTo(c.sx, c.sy);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(d.sx, d.sy);
      ctx.lineTo(c.sx, c.sy);
      ctx.stroke();
      // Cracks / debris freckles based on seed.
      if (seed > 0.78) {
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        const px = wx + TILE * (0.2 + (seed * 7) % 0.6);
        const py = wy + TILE * (0.2 + (seed * 13) % 0.6);
        const sp = worldToScreen(px, py, cam, w, h);
        ctx.fillRect(sp.sx, sp.sy, 4, 1);
        ctx.fillRect(sp.sx, sp.sy + 2, 2, 1);
      }
    }
  }
}

// ── Dynamic lighting — nearest torch lookup ──────────────────────────────
// Finds the closest dungeon torch to a world point by scanning chunks in a
// ±3-tile neighbourhood. Returns a unit vector pointing AWAY from the light
// plus the distance. drawDynamicShadow uses these to orient + stretch the
// ground shadow so the actor visibly leans away from each torch.
function nearestTorch(wx: number, wy: number): { dx: number; dy: number; dist: number } {
  const SPAN = TILE * 4;
  const minTX = Math.floor((wx - SPAN) / TILE);
  const maxTX = Math.ceil((wx + SPAN) / TILE);
  const minTY = Math.floor((wy - SPAN) / TILE);
  const maxTY = Math.ceil((wy + SPAN) / TILE);
  let bestDx = 0.5, bestDy = 0.6, bestD2 = Infinity;
  for (let ty = minTY; ty <= maxTY; ty++) {
    for (let tx = minTX; tx <= maxTX; tx++) {
      if ((tx + ty * 7) % 5 !== 0) continue;
      if (!DUNGEON || !DUNGEON.floorTiles.has(`${tx},${ty}`)) continue;
      const seed = tileSeed(tx, ty);
      const tcx = tx * TILE + (seed * TILE * 0.6 + TILE * 0.2);
      const tcy = ty * TILE + ((seed * 9.3) % 1) * TILE * 0.6 + TILE * 0.2;
      const dx = wx - tcx, dy = wy - tcy;
      const dd = dx * dx + dy * dy;
      if (dd < bestD2) { bestD2 = dd; bestDx = dx; bestDy = dy; }
    }
  }
  const d = Math.sqrt(bestD2);
  if (d < 1) return { dx: 0.5, dy: 0.6, dist: 999 };
  return { dx: bestDx / d, dy: bestDy / d, dist: d };
}

// Oriented ellipse shadow that grows + thins as the actor moves away from
// the nearest torch. Aligns long axis with the "away" direction.
function drawDynamicShadow(ctx: CanvasRenderingContext2D, sx: number, sy: number, r: number, scale: number, shDx: number, shDy: number, dist: number) {
  // Closer to torch → tighter, darker shadow under feet. Far → stretched and faded.
  const proximity = Math.max(0, Math.min(1, 1 - dist / 380));   // 0 (far) .. 1 (very close)
  const stretch = 1.05 + (1 - proximity) * 1.20;                  // 1.05 .. 2.25
  const alpha   = 0.55 - (1 - proximity) * 0.18;                  // 0.55 .. 0.37
  ctx.save();
  ctx.translate(sx + shDx * r * 0.25 * scale, sy + r * 0.86 * scale + shDy * r * 0.18 * scale);
  ctx.rotate(Math.atan2(shDy, shDx));
  ctx.scale(stretch * scale, 0.42 * scale);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  grad.addColorStop(0, `rgba(0,0,0,${alpha})`);
  grad.addColorStop(0.6, `rgba(0,0,0,${alpha * 0.45})`);
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

// ── Wall render — top face + side face for fake-3D depth ────────────────
function drawWall(ctx: CanvasRenderingContext2D, w: Wall, cam: { x: number; y: number }, cw: number, ch: number) {
  // Walls render axis-aligned (no proj X-compress). Vertical surfaces don't
  // narrow with depth like the floor does, AND it lets us anchor the texture
  // pattern to world coords exactly — no slip when the camera pans.
  const w2s = (wx: number, wy: number) => ({ sx: wx - cam.x + cw / 2, sy: wy - cam.y + ch / 2 });
  // Side face is only meaningful for horizontal walls (those running east-west,
  // wider than tall) — they have a south-facing "front" visible from the
  // camera. Vertical walls render top-face-only.
  const isHorizontal = w.w >= w.h;
  const sTL = w2s(w.x,           w.y + w.h);
  const sTR = w2s(w.x + w.w,     w.y + w.h);
  const sBL = w2s(w.x,           w.y + w.h + WALL_HEIGHT);
  const sBR = w2s(w.x + w.w,     w.y + w.h + WALL_HEIGHT);

  // Side face — only rendered for horizontal walls. A vertical wall's
  // south face is a thin sliver that just adds noise in top-down view.
  if (isHorizontal) {
    ctx.beginPath();
    ctx.moveTo(sTL.sx, sTL.sy);
    ctx.lineTo(sTR.sx, sTR.sy);
    ctx.lineTo(sBR.sx, sBR.sy);
    ctx.lineTo(sBL.sx, sBL.sy);
    ctx.closePath();
    let sidePat: CanvasPattern | null = null;
    if (WALL_TEX.side) sidePat = ctx.createPattern(WALL_TEX.side, 'repeat');
    if (sidePat) {
      const sc = 0.36;
      sidePat.setTransform(new DOMMatrix().translate(-cam.x, -cam.y).scale(sc));
      ctx.fillStyle = sidePat;
      ctx.fill();
      const shade = ctx.createLinearGradient(sTL.sx, sTL.sy, sBL.sx, sBL.sy);
      shade.addColorStop(0, 'rgba(254,240,138,0.18)');
      shade.addColorStop(0.25, 'rgba(0,0,0,0.10)');
      shade.addColorStop(1, 'rgba(0,0,0,0.70)');
      ctx.fillStyle = shade;
      ctx.fill();
    } else {
      const sideGrad = ctx.createLinearGradient(sTL.sx, sTL.sy, sBL.sx, sBL.sy);
      sideGrad.addColorStop(0, '#1c1917');
      sideGrad.addColorStop(1, '#0c0a09');
      ctx.fillStyle = sideGrad;
      ctx.fill();
    }
  }

  // Top face — painted stone cap from above.
  const tTL = w2s(w.x,           w.y          );
  const tTR = w2s(w.x + w.w,     w.y          );
  const tBL = w2s(w.x,           w.y + w.h    );
  const tBR = w2s(w.x + w.w,     w.y + w.h    );
  ctx.beginPath();
  ctx.moveTo(tTL.sx, tTL.sy);
  ctx.lineTo(tTR.sx, tTR.sy);
  ctx.lineTo(tBR.sx, tBR.sy);
  ctx.lineTo(tBL.sx, tBL.sy);
  ctx.closePath();
  let topPat: CanvasPattern | null = null;
  if (WALL_TEX.top) topPat = ctx.createPattern(WALL_TEX.top, 'repeat');
  if (topPat) {
    const sc = 0.18;                          // chunkier scale on the top
    topPat.setTransform(new DOMMatrix().translate(-cam.x, -cam.y).scale(sc));
    ctx.fillStyle = topPat;
    ctx.fill();
    // Cool dark tint pushes the top into the dungeon's mood and separates
    // it from the painted floor underneath.
    ctx.fillStyle = 'rgba(15,23,42,0.30)';
    ctx.fill();
  } else {
    ctx.fillStyle = '#2a2825';
    ctx.fill();
  }

  // Front-edge highlight — only on horizontal walls (where the side face
  // exists). Vertical walls get a soft outline instead.
  if (isHorizontal) {
    ctx.strokeStyle = 'rgba(254,240,138,0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(sTL.sx, sTL.sy);
    ctx.lineTo(sTR.sx, sTR.sy);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tTL.sx, tTL.sy);
  ctx.lineTo(tTR.sx, tTR.sy);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tTL.sx, tTL.sy);
  ctx.lineTo(tBL.sx, tBL.sy);
  ctx.stroke();
}

// ── Player render — painted sprite sheet + canvas fallback ──────────────
// Maps logical movement velocity into a quantised facing direction. Vertical
// motion dominates over horizontal so a slight diagonal still reads as the
// primary axis (top-down 3/4 convention).
function quantiseDir(vx: number, vy: number, fallback: Dir3 | 'W'): { dir: Dir3; flip: boolean } {
  const ax = Math.abs(vx), ay = Math.abs(vy);
  if (ax < 5 && ay < 5) {
    if (fallback === 'W') return { dir: 'E', flip: true };
    return { dir: fallback as Dir3, flip: false };
  }
  if (ay >= ax) return { dir: vy > 0 ? 'S' : 'N', flip: false };
  return { dir: 'E', flip: vx < 0 };
}

function drawPlayerSprite(ctx: CanvasRenderingContext2D, sx: number, sy: number, scale: number, t: number, vx: number, vy: number, lastDir: Dir3 | 'W') {
  const ax = Math.abs(vx), ay = Math.abs(vy);
  const moving = ax > 5 || ay > 5;
  const q = quantiseDir(vx, vy, moving ? lastDir : lastDir);
  const dir: Dir3 = moving ? q.dir : (lastDir === 'W' ? 'E' : lastDir);
  const flip = q.flip || (!moving && lastDir === 'W');
  // Procedural walk animation — applied to the idle sprite while moving.
  // Step frequency loops twice per "stride". Bob lifts the body on the up
  // half of the step; lateral sway rolls the body side-to-side; a tiny
  // scale pulse compresses on the planted foot. Net effect reads as a
  // smooth walk cycle without ever swapping frames (zero drift).
  const stepPhase = moving ? (t * 0.0085) % (Math.PI * 2) : 0;
  const bob       = moving ? -Math.abs(Math.sin(stepPhase)) * 3.5 : Math.sin(t * 0.0035) * 1.0;
  const swayX     = moving ? Math.cos(stepPhase * 0.5) * 1.2 : 0;
  const squashY   = moving ? 1 + Math.sin(stepPhase * 2) * 0.04 : 1;
  const tiltDeg   = moving ? Math.cos(stepPhase) * 1.6 : 0;
  const img = HERO_SPRITES.idle[dir];
  if (!img) return false;

  // 1024x1024 source rendered at 96 logical units, scaled by depth.
  const SIZE = 96 * scale;
  const drawW = SIZE;
  const drawH = SIZE * squashY;
  const drawX = sx - drawW / 2 + swayX;
  const drawY = sy - drawH * 0.94 + bob;
  ctx.save();
  // Tilt subtle pivot about the feet centre.
  ctx.translate(sx + swayX, sy);
  ctx.rotate((tiltDeg * Math.PI) / 180);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(img, -drawW / 2, drawY - sy, drawW, drawH);
  ctx.restore();
  return true;
  void drawX;
}

function drawPlayer(ctx: CanvasRenderingContext2D, sx: number, sy: number, r: number, t: number, facing: number, vx: number, vy: number, lastDir: Dir3 | 'W', scale: number, shDx: number, shDy: number, shDist: number) {
  // Dynamic torch-driven shadow — stretches away from the nearest dungeon light.
  drawDynamicShadow(ctx, sx, sy, r, scale, shDx, shDy, shDist);

  // Painted sprite path — once images are loaded we render the painted
  // hero on top of the contact shadow and skip the canvas-primitive armor
  // (knight body, sword arm, visor) below.
  if (heroSpritesReady && drawPlayerSprite(ctx, sx, sy, scale, t, vx, vy, lastDir)) {
    return;
  }

  const bob = Math.sin(t * 0.012) * 1.3;

  // Cape / cloak behind shoulders.
  ctx.fillStyle = '#1e1b4b';
  ctx.beginPath();
  ctx.ellipse(sx, sy + r * 0.2 + bob, r * 1.1, r * 0.8, 0, 0, Math.PI * 2);
  ctx.fill();

  // Body armor — dark plate with cyan rim.
  const grad = ctx.createLinearGradient(sx - r, sy - r + bob, sx + r, sy + r + bob);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1e293b');
  grad.addColorStop(1, '#020617');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(sx, sy + bob, r, 0, Math.PI * 2);
  ctx.fill();

  // Rim light (cyan from behind).
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 2.5;
  ctx.shadowBlur = 10;
  ctx.shadowColor = '#22d3ee';
  ctx.beginPath();
  ctx.arc(sx, sy + bob, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Helmet visor (slim cyan slit).
  const hx = sx;
  const hy = sy - r * 0.35 + bob;
  ctx.fillStyle = '#1e293b';
  ctx.beginPath();
  ctx.arc(hx, hy, r * 0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#22d3ee';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // Glowing visor slit.
  ctx.fillStyle = '#67e8f9';
  ctx.shadowBlur = 8;
  ctx.shadowColor = '#22d3ee';
  ctx.fillRect(hx - r * 0.32, hy - 1, r * 0.64, 3);
  ctx.shadowBlur = 0;

  // Sword arm — points roughly toward facing direction.
  const armLen = r * 1.05;
  const ax = sx + Math.cos(facing) * armLen;
  const ay = sy + bob + Math.sin(facing) * armLen * 0.6;
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(sx + Math.cos(facing) * r * 0.4, sy + bob + Math.sin(facing) * r * 0.4);
  ctx.lineTo(ax, ay);
  ctx.stroke();
  // Glowing tip.
  ctx.fillStyle = '#22d3ee';
  ctx.shadowBlur = 12;
  ctx.shadowColor = '#22d3ee';
  ctx.beginPath();
  ctx.arc(ax, ay, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
}

// Painted enemy sprite render with procedural walk animation. Mirrors the
// hero approach: idle in 3 cardinal directions, W=E flipped, body bob+sway
// while the enemy chases. Falls through to the canvas-primitive renderer
// below when sprites haven't finished loading.
function drawEnemySprite(ctx: CanvasRenderingContext2D, sx: number, sy: number, scale: number, t: number, vx: number, vy: number, key: EnemyKey): boolean {
  const ax = Math.abs(vx), ay = Math.abs(vy);
  const moving = ax > 5 || ay > 5;
  let dir: Dir3 = 'S';
  let flip = false;
  if (ay >= ax) dir = vy > 0 ? 'S' : 'N';
  else { dir = 'E'; flip = vx < 0; }
  const stepPhase = moving ? (t * 0.0085 + sx * 0.013) % (Math.PI * 2) : 0;
  const bob       = moving ? -Math.abs(Math.sin(stepPhase)) * 3.0 : Math.sin(t * 0.0035 + sx * 0.02) * 1.2;
  const swayX     = moving ? Math.cos(stepPhase * 0.5) * 1.0 : 0;
  const squashY   = moving ? 1 + Math.sin(stepPhase * 2) * 0.035 : 1;
  const tiltDeg   = moving ? Math.cos(stepPhase) * 1.3 : 0;
  const img = ENEMY_SPRITES[key].idle[dir];
  if (!img) return false;
  const SIZE = (key === 'brute' ? 124 : 92) * scale;
  const drawW = SIZE;
  const drawH = SIZE * squashY;
  ctx.save();
  ctx.translate(sx + swayX, sy);
  ctx.rotate((tiltDeg * Math.PI) / 180);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(img, -drawW / 2, -drawH * 0.94 + bob, drawW, drawH);
  ctx.restore();
  return true;
}

// ── Enemy renders — silhouette-first so they read at small scale ─────────
function drawSkeleton(ctx: CanvasRenderingContext2D, sx: number, sy: number, r: number, t: number, shDx = 0.5, shDy = 0.6, shDist = 999, scale = 1, vx = 0, vy = 0) {
  drawDynamicShadow(ctx, sx, sy, r, 1, shDx, shDy, shDist);
  if (heroSpritesReady && drawEnemySprite(ctx, sx, sy, scale, t, vx, vy, 'skeleton')) return;
  const bob = Math.sin(t * 0.015 + sx * 0.03) * 1.5;
  // Bone body — pale cream with cracked dark joints.
  ctx.fillStyle = '#e7d8b8';
  ctx.beginPath();
  ctx.arc(sx, sy + bob, r, 0, Math.PI * 2);
  ctx.fill();
  // Rim of decay — dark green-tinted edge.
  ctx.strokeStyle = '#3f6212';
  ctx.lineWidth = 2;
  ctx.stroke();
  // Skull holes — eye sockets.
  ctx.fillStyle = '#0f172a';
  ctx.beginPath(); ctx.arc(sx - r * 0.3, sy - r * 0.1 + bob, r * 0.18, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(sx + r * 0.3, sy - r * 0.1 + bob, r * 0.18, 0, Math.PI * 2); ctx.fill();
  // Glowing red points inside sockets.
  ctx.fillStyle = '#ef4444';
  ctx.shadowBlur = 6;
  ctx.shadowColor = '#ef4444';
  ctx.fillRect(sx - r * 0.32, sy - r * 0.12 + bob, 2, 2);
  ctx.fillRect(sx + r * 0.28, sy - r * 0.12 + bob, 2, 2);
  ctx.shadowBlur = 0;
  // Jaw — three vertical teeth.
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 1.5;
  for (let i = -1; i <= 1; i++) {
    ctx.beginPath();
    ctx.moveTo(sx + i * r * 0.2, sy + r * 0.3 + bob);
    ctx.lineTo(sx + i * r * 0.2, sy + r * 0.5 + bob);
    ctx.stroke();
  }
}

function drawWraith(ctx: CanvasRenderingContext2D, sx: number, sy: number, r: number, t: number, scale = 1, vx = 0, vy = 0) {
  if (heroSpritesReady && drawEnemySprite(ctx, sx, sy, scale, t, vx, vy, 'wraith')) return;
  const bob = Math.sin(t * 0.01 + sx * 0.02) * 3;
  // No ground shadow — it floats. Just a faint blue glow patch beneath.
  ctx.save();
  ctx.translate(sx, sy + r * 0.95);
  ctx.scale(1.0, 0.35);
  const sh = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 0.7);
  sh.addColorStop(0, 'rgba(96,165,250,0.4)');
  sh.addColorStop(1, 'rgba(96,165,250,0)');
  ctx.fillStyle = sh;
  ctx.beginPath(); ctx.arc(0, 0, r * 0.7, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  // Wispy translucent body.
  for (let i = 3; i >= 0; i--) {
    const a = 0.18 + (3 - i) * 0.12;
    ctx.fillStyle = `rgba(96,165,250,${a})`;
    ctx.beginPath();
    ctx.ellipse(sx, sy + bob - i * 2, r - i * 1.5, r + i * 1.5, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // Eyes — bright cyan slits.
  ctx.fillStyle = '#67e8f9';
  ctx.shadowBlur = 12;
  ctx.shadowColor = '#22d3ee';
  ctx.fillRect(sx - r * 0.4, sy - r * 0.15 + bob, r * 0.25, 3);
  ctx.fillRect(sx + r * 0.15, sy - r * 0.15 + bob, r * 0.25, 3);
  ctx.shadowBlur = 0;
}

function drawBrute(ctx: CanvasRenderingContext2D, sx: number, sy: number, r: number, t: number, shDx = 0.5, shDy = 0.6, shDist = 999, scale = 1, vx = 0, vy = 0) {
  drawDynamicShadow(ctx, sx, sy, r, 1.15, shDx, shDy, shDist);
  if (heroSpritesReady && drawEnemySprite(ctx, sx, sy, scale, t, vx, vy, 'brute')) return;
  const bob = Math.sin(t * 0.008 + sx * 0.02) * 1;
  // Hulking dark red body.
  const grad = ctx.createRadialGradient(sx - r * 0.3, sy - r * 0.3 + bob, 0, sx, sy + bob, r);
  grad.addColorStop(0, '#991b1b');
  grad.addColorStop(0.7, '#7f1d1d');
  grad.addColorStop(1, '#450a0a');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(sx, sy + bob, r, 0, Math.PI * 2);
  ctx.fill();
  // Spike crown.
  ctx.fillStyle = '#0f172a';
  for (let i = -1; i <= 1; i++) {
    const cx = sx + i * 6;
    const cy = sy - r * 0.85 + bob;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx - 4, cy + 8);
    ctx.lineTo(cx + 4, cy + 8);
    ctx.closePath();
    ctx.fill();
  }
  // Glowing red eyes.
  ctx.fillStyle = '#ef4444';
  ctx.shadowBlur = 10;
  ctx.shadowColor = '#ef4444';
  ctx.fillRect(sx - r * 0.35, sy - r * 0.1 + bob, 4, 3);
  ctx.fillRect(sx + r * 0.2, sy - r * 0.1 + bob, 4, 3);
  ctx.shadowBlur = 0;
  // Outline.
  ctx.strokeStyle = '#fee2e2';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(sx, sy + bob, r, 0, Math.PI * 2);
  ctx.stroke();
}

// Smooth curved blade trail. Instead of a few discrete echo arcs (which
// strobed visibly), we draw 28 thin overlapping segments from a fixed trail
// length behind the leading edge, with both width and alpha tapering up
// toward the tip. A broad cyan glow halo sits behind everything, the
// leading edge gets a bright white spike, and a few outward speed lines
// fly off the blade tip for extra punch.
function drawSlash(ctx: CanvasRenderingContext2D, sx: number, sy: number, scale: number, slash: Slash, now: number) {
  const tNorm = (now - slash.startedAt) / slash.duration;
  if (tNorm < 0 || tNorm >= 1) return;
  const halfArc = slash.arc / 2;
  // Leading edge angle (relative to slash.angle): −halfArc → +halfArc as t goes 0→1.
  const sweep = -halfArc + slash.arc * tNorm;
  const fade = 1 - tNorm;
  const arcR = slash.range * 0.92 * scale;
  // Trail length behind the leading edge — clamped so it doesn't loop.
  const trailLen = Math.min(slash.arc * 0.85, Math.PI * 0.62);
  const trailStart = Math.max(-halfArc, sweep - trailLen);

  ctx.save();
  ctx.translate(sx, sy);
  ctx.rotate(slash.angle);

  // Broad cyan halo behind the whole trail.
  ctx.shadowBlur = 24 * scale;
  ctx.shadowColor = '#22d3ee';
  ctx.strokeStyle = `rgba(34,211,238,${0.32 * fade})`;
  ctx.lineWidth = 14 * scale;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, arcR, trailStart, sweep);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Tapered ribbon — 28 thin segments along the same arc. Width + alpha
  // both ramp via easeIn so the tail is whisper-thin and the leading edge
  // is solid.
  const SEGS = 28;
  for (let i = 0; i < SEGS; i++) {
    const u0 = i / SEGS;
    const u1 = Math.min(1, (i + 1.05) / SEGS);     // 5% overlap kills seams
    const a0 = trailStart + (sweep - trailStart) * u0;
    const a1 = trailStart + (sweep - trailStart) * u1;
    const taper = Math.pow(u1, 1.4);                // 0 at tail, 1 at tip
    ctx.strokeStyle = `rgba(165,243,252,${(0.18 + taper * 0.62) * fade})`;
    ctx.lineWidth = (1.6 + taper * 5.0) * scale;
    ctx.beginPath();
    ctx.arc(0, 0, arcR, a0, a1);
    ctx.stroke();
  }

  // Leading edge — bright white spike, very narrow and crisp.
  ctx.shadowBlur = 18 * scale;
  ctx.shadowColor = '#67e8f9';
  ctx.strokeStyle = `rgba(255,255,255,${0.95 * fade})`;
  ctx.lineWidth = 3.4 * scale;
  ctx.beginPath();
  ctx.arc(0, 0, arcR, sweep - 0.06, sweep + 0.04);
  ctx.stroke();
  ctx.shadowBlur = 0;

  // Speed lines flicking off the blade tip — early swing only.
  if (tNorm < 0.55) {
    const tipX = Math.cos(sweep) * arcR;
    const tipY = Math.sin(sweep) * arcR;
    const tan  = sweep + Math.PI / 2;                  // tangent direction
    const tdx = Math.cos(tan), tdy = Math.sin(tan);
    ctx.strokeStyle = `rgba(255,255,255,${0.45 * fade})`;
    ctx.lineWidth = 2 * scale;
    for (let i = -1; i <= 1; i++) {
      const offset = i * 7 * scale;
      const px = tipX + tdx * offset * 0;
      const py = tipY + tdy * offset * 0;
      void px; void py;
      const startR = arcR + 6 * scale;
      const endR   = arcR + (20 + Math.abs(i) * 4) * scale;
      const a = sweep + i * 0.05;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * startR, Math.sin(a) * startR);
      ctx.lineTo(Math.cos(a) * endR,   Math.sin(a) * endR);
      ctx.stroke();
    }
  }

  // Inner highlight crescent — a small bright sliver tracing just inside
  // the leading edge to read as the blade itself.
  ctx.strokeStyle = `rgba(255,255,255,${0.65 * fade})`;
  ctx.lineWidth = 1.4 * scale;
  ctx.beginPath();
  ctx.arc(0, 0, arcR - 6 * scale, sweep - 0.30, sweep + 0.02);
  ctx.stroke();

  ctx.restore();
}

function drawTorch(ctx: CanvasRenderingContext2D, sx: number, sy: number, t: number, scale: number) {
  // Stone base.
  ctx.fillStyle = '#1f2937';
  ctx.fillRect(sx - 5 * scale, sy + 4 * scale, 10 * scale, 8 * scale);
  // Pole.
  ctx.fillStyle = '#3f3f46';
  ctx.fillRect(sx - 1 * scale, sy - 4 * scale, 2 * scale, 12 * scale);
  // Flame — flickering ellipse stack.
  const flick = 0.85 + 0.15 * Math.sin(t * 0.025 + sx);
  for (let i = 3; i >= 0; i--) {
    const colors = ['rgba(254,240,138,0.85)', 'rgba(251,146,60,0.7)', 'rgba(239,68,68,0.55)', 'rgba(0,0,0,0)'];
    ctx.fillStyle = colors[i];
    ctx.beginPath();
    ctx.ellipse(sx, sy - 8 * scale - i * 1.5 * scale, (3 - i * 0.5) * scale * flick, (5 - i) * scale * flick, 0, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawPickup(ctx: CanvasRenderingContext2D, p: Pickup, sx: number, sy: number, t: number, scale: number) {
  const bob = Math.sin(t * 0.005 + p.x * 0.01) * 2;
  if (p.type === 'gold') {
    ctx.fillStyle = 'rgba(251,191,36,0.4)';
    ctx.beginPath(); ctx.arc(sx, sy + bob, 9 * scale, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fbbf24';
    ctx.shadowBlur = 8;
    ctx.shadowColor = '#fbbf24';
    ctx.beginPath(); ctx.arc(sx, sy + bob, 5 * scale, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
  } else if (p.type === 'gem') {
    ctx.save();
    ctx.translate(sx, sy + bob);
    ctx.rotate(t * 0.001);
    ctx.fillStyle = '#22d3ee';
    ctx.shadowBlur = 14;
    ctx.shadowColor = '#22d3ee';
    ctx.beginPath();
    ctx.moveTo(0, -6 * scale);
    ctx.lineTo(5 * scale, 0);
    ctx.lineTo(0, 6 * scale);
    ctx.lineTo(-5 * scale, 0);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.restore();
  } else {
    // hp potion — red flask.
    ctx.fillStyle = '#ef4444';
    ctx.shadowBlur = 8;
    ctx.shadowColor = '#ef4444';
    ctx.beginPath();
    ctx.arc(sx, sy + bob, 6 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillRect(sx - 1 * scale, sy + bob - 3 * scale, 2 * scale, 6 * scale);
    ctx.fillRect(sx - 3 * scale, sy + bob - 1 * scale, 6 * scale, 2 * scale);
    ctx.shadowBlur = 0;
  }
}

// ── Component ────────────────────────────────────────────────────────────
function GameView({ onExit }: { onExit: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef<any>(null);

  const [hp, setHp] = useState(PLAYER_MAX_HP);
  const [maxHp, setMaxHp] = useState(PLAYER_MAX_HP);
  const [gold, setGold] = useState(0);
  const [depth, setDepth] = useState(0);
  const [level, setLevel] = useState(1);
  const [outcome, setOutcome] = useState<'playing' | 'dead'>('playing');
  const [pickChoices, setPickChoices] = useState<Upgrade[] | null>(null);
  const [summary, setSummary] = useState<{ depth: number; gold: number; kills: number; survived: number } | null>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const [bestRef] = useState(() => loadData().stats || {});

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    const resize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    resize(); window.addEventListener('resize', resize);

    // Generate a fresh procedural dungeon for this run. Spatial wall hash
    // is rebuilt inside setDungeon.
    const dungeon = generateDungeon();
    setDungeon(dungeon);
    const spawnRoom = dungeon.rooms[0];
    const spawnX = spawnRoom.x + spawnRoom.w / 2;
    const spawnY = spawnRoom.y + spawnRoom.h / 2;

    const torches: Torch[] = [];

    const state = {
      player: { x: spawnX, y: spawnY, vx: 0, vy: 0, facing: 0, lastDir: 'S' as Dir3 | 'W' },
      cam: { x: spawnX, y: spawnY },
      hp: PLAYER_MAX_HP,
      maxHp: PLAYER_MAX_HP,
      enemies: [] as Enemy[],
      slashes: [] as Slash[],
      pickups: [] as Pickup[],
      particles: [] as Particle[],
      floatingTexts: [] as FloatingText[],
      gold: 0,
      kills: 0,
      combo: 0,
      comboUntil: 0,
      mods: initialMods(),
      taken: {} as Record<string, number>,
      // Chunks the player has entered (or had in their immediate
      // neighbourhood). Used for room-by-room fog of war.
      explored: new Set<string>() as Set<string>,
      depth: 0,
      level: 1,
      xp: 0,
      xpToNext: 12,
      shake: 0,
      hitstop: 0,
      fireCd: 0,
      spawnCd: 1.5,
      runStartedAt: performance.now(),
      ended: false,
      paused: false,
      joy: { active: false, baseX: 0, baseY: 0, dx: 0, dy: 0 },
      torches,
    };
    stateRef.current = state;

    // Pointer / touch handling — touch-anywhere joystick.
    const onTouchStart = (ev: TouchEvent) => {
      resumeAudio(); startMusic();
      const t = ev.touches[0];
      state.joy.active = true;
      state.joy.baseX = t.clientX; state.joy.baseY = t.clientY;
      state.joy.dx = 0; state.joy.dy = 0;
    };
    const onTouchMove = (ev: TouchEvent) => {
      if (!state.joy.active) return;
      const t = ev.touches[0];
      const dx = t.clientX - state.joy.baseX, dy = t.clientY - state.joy.baseY;
      const max = 60;
      const l = Math.hypot(dx, dy) || 1;
      const c = Math.min(1, l / max);
      state.joy.dx = (dx / l) * c; state.joy.dy = (dy / l) * c;
    };
    const onTouchEnd = () => { state.joy.active = false; state.joy.dx = 0; state.joy.dy = 0; };
    canvas.addEventListener('touchstart', onTouchStart, { passive: true });
    canvas.addEventListener('touchmove', onTouchMove, { passive: true });
    canvas.addEventListener('touchend', onTouchEnd, { passive: true });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: true });
    const onPointerDown = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch') return;
      resumeAudio(); startMusic();
      state.joy.active = true;
      state.joy.baseX = ev.clientX; state.joy.baseY = ev.clientY;
      state.joy.dx = 0; state.joy.dy = 0;
      canvas.setPointerCapture(ev.pointerId);
    };
    const onPointerMove = (ev: PointerEvent) => {
      if (ev.pointerType === 'touch') return;
      if (!state.joy.active) return;
      const dx = ev.clientX - state.joy.baseX, dy = ev.clientY - state.joy.baseY;
      const max = 60;
      const l = Math.hypot(dx, dy) || 1;
      const c = Math.min(1, l / max);
      state.joy.dx = (dx / l) * c; state.joy.dy = (dy / l) * c;
    };
    const onPointerUp = () => { state.joy.active = false; state.joy.dx = 0; state.joy.dy = 0; };
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerUp);

    let last = performance.now();
    let raf = 0;

    function pickTarget(): Enemy | null {
      let best: Enemy | null = null;
      let bestD = Infinity;
      for (const e of state.enemies) {
        if (!e.alive) continue;
        const d = Math.hypot(e.x - state.player.x, e.y - state.player.y);
        if (d < bestD && d < 540) { bestD = d; best = e; }
      }
      return best;
    }

    function endRun() {
      state.ended = true;
      const survived = Math.round((performance.now() - state.runStartedAt) / 1000);
      setOutcome('dead');
      const data = loadData();
      data.coins = (data.coins || 0) + state.gold;
      data.stats = data.stats || {};
      data.stats.totalRuns = (data.stats.totalRuns || 0) + 1;
      data.stats.totalKills = (data.stats.totalKills || 0) + state.kills;
      data.stats.bestDungeonDepth = Math.max(data.stats.bestDungeonDepth || 0, state.depth);
      data.stats.bestDungeonGold = Math.max(data.stats.bestDungeonGold || 0, state.gold);
      data.stats.bestDungeonKills = Math.max(data.stats.bestDungeonKills || 0, state.kills);
      saveData(data);
      setSummary({ depth: state.depth, gold: state.gold, kills: state.kills, survived });
      stopMusic();
      sfx.defeat();
      haptic.error();
    }

    const loop = (now: number) => {
      const realDt = Math.min(0.05, (now - last) / 1000);
      let dt = realDt;
      last = now;
      if (state.paused || state.ended) {
        raf = requestAnimationFrame(loop);
        return;
      }
      if (state.hitstop > 0) {
        state.hitstop = Math.max(0, state.hitstop - realDt);
        dt = 0;
      }
      // Combo decay — stack clears if no kill within the window.
      if (state.combo > 0 && now > state.comboUntil) state.combo = 0;

      // ── Player movement ───────────────────────────────────────────────
      state.player.vx = state.joy.dx * PLAYER_SPEED * state.mods.speedMul;
      state.player.vy = state.joy.dy * PLAYER_SPEED * state.mods.speedMul;
      // Sub-step integration prevents tunneling — for a single frame at
      // 60 FPS the player can move ~5 px; we cap each substep at half the
      // wall thickness so even a 5x speed buff can't skip past a wall.
      const moveX = state.player.vx * dt;
      const moveY = state.player.vy * dt;
      const maxStep = WALL_THICK * 0.4;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(moveX), Math.abs(moveY)) / maxStep));
      const stepX = moveX / steps;
      const stepY = moveY / steps;
      for (let s = 0; s < steps; s++) {
        const wallsAroundPlayer = getNearbyWalls(state.player.x, state.player.y);
        state.player.x += stepX;
        ({ x: state.player.x, y: state.player.y } = resolveWallSlide(state.player.x, state.player.y, PLAYER_R, wallsAroundPlayer));
        state.player.y += stepY;
        ({ x: state.player.x, y: state.player.y } = resolveWallSlide(state.player.x, state.player.y, PLAYER_R, wallsAroundPlayer));
      }
      const mvLen = Math.hypot(state.player.vx, state.player.vy);
      if (mvLen > 5) {
        state.player.facing = Math.atan2(state.player.vy, state.player.vx);
        // Quantise to 4-direction sprite axis (left maps to 'W' which uses
        // the right-side sheet flipped at draw time).
        const ax = Math.abs(state.player.vx), ay = Math.abs(state.player.vy);
        if (ay >= ax) state.player.lastDir = state.player.vy > 0 ? 'S' : 'N';
        else state.player.lastDir = state.player.vx > 0 ? 'E' : 'W';
      }

      // ── Camera follow ─────────────────────────────────────────────────
      const lerpAmt = 1 - Math.exp(-realDt * 5);
      state.cam.x += (state.player.x - state.cam.x) * lerpAmt;
      state.cam.y += (state.player.y - state.cam.y) * lerpAmt;

      // Mark the player's current chunk and its 8 neighbours as explored —
      // anything else stays in fog. Adjacent chunks are visible because the
      // player can see through doorways into them.
      {
        const pcx = Math.floor(state.player.x / CHUNK);
        const pcy = Math.floor(state.player.y / CHUNK);
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            state.explored.add(`${pcx + dx},${pcy + dy}`);
          }
        }
      }

      // Track depth — total distance walked / 100 (rough "feet" unit).
      state.depth = Math.max(state.depth, Math.round(Math.hypot(state.player.x, state.player.y) / 12));

      // ── Auto-attack (melee slash) ─────────────────────────────────────
      // Find the nearest enemy within sword reach + a small leash so the
      // player rushes into combat naturally (VS-style). If anything is in
      // range the cooldown ticks and the hero swings a wide arc toward it.
      state.fireCd -= dt;
      if (state.fireCd <= 0) {
        let target: Enemy | null = null;
        let bestD = Infinity;
        const swingRange = SLASH_RANGE * state.mods.rangeMul;
        const swingArc   = SLASH_ARC   * state.mods.arcMul;
        const reach = swingRange + 14;
        for (const e of state.enemies) {
          if (!e.alive) continue;
          const dx2 = e.x - state.player.x, dy2 = e.y - state.player.y;
          const dd = dx2 * dx2 + dy2 * dy2;
          if (dd < bestD && dd < (reach + e.r) ** 2) { bestD = dd; target = e; }
        }
        if (target) {
          const dx = target.x - state.player.x;
          const dy = target.y - state.player.y;
          const angle = Math.atan2(dy, dx);
          state.slashes.push({
            x: state.player.x, y: state.player.y,
            angle,
            arc: swingArc,
            range: swingRange,
            startedAt: now,
            duration: SLASH_DURATION_MS,
            dmg: (14 + state.level * 2) * state.mods.dmgMul,
            hits: new Set(),
          });
          state.player.facing = angle;
          const comboMul = Math.max(0.4, 1 / (1 + state.combo * 0.08));
          state.fireCd = (SLASH_INTERVAL * comboMul) / state.mods.attackSpeedMul;
          sfx.fire();
          haptic.light();
        } else {
          state.fireCd = 0.12;
        }
      }

      // ── Slash update + hit detection ──────────────────────────────────
      for (const s of state.slashes) {
        const elapsed = now - s.startedAt;
        const tNorm = elapsed / s.duration;
        // Active damage window — middle 40% of the swing, when the blade
        // is sweeping at peak speed.
        if (tNorm < 0.25 || tNorm > 0.7) continue;
        for (const e of state.enemies) {
          if (!e.alive || s.hits.has(e)) continue;
          const dx = e.x - s.x, dy = e.y - s.y;
          const d = Math.hypot(dx, dy);
          if (d > s.range + e.r) continue;
          // Angular check — enemy must be inside the arc cone.
          const ang = Math.atan2(dy, dx);
          let diff = ang - s.angle;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          if (Math.abs(diff) > s.arc / 2) continue;
          // HIT.
          s.hits.add(e);
          const crit = Math.random() < (0.15 + state.mods.critBonus);
          const dmg = crit ? s.dmg * 2 : s.dmg;
          e.hp -= dmg;
          // Knockback — push the enemy away from the slash origin. Heavier
          // enemies absorb the hit and slide less. Crit doubles the punch.
          const massMul = e.type === 'brute' ? 0.32 : e.type === 'wraith' ? 0.55 : 1.0;
          const force = (crit ? 520 : 320) * massMul * state.mods.knockMul;
          const kdx = (e.x - s.x) / (d || 1);
          const kdy = (e.y - s.y) / (d || 1);
          e.knockX = (e.knockX || 0) + kdx * force;
          e.knockY = (e.knockY || 0) + kdy * force;
          spawnFloatingText(
            state.floatingTexts,
            e.x, e.y - e.r - 4,
            crit ? `${Math.round(dmg)}!` : `${Math.round(dmg)}`,
            crit ? '#fbbf24' : '#fff',
            crit ? 16 : 11,
          );
          spawnBurst(state.particles, e.x, e.y, crit ? 9 : 5, crit ? '#fbbf24' : '#22d3ee');
          if (crit) { state.hitstop = Math.max(state.hitstop, 0.07); state.shake = Math.max(state.shake, 6); sfx.crit(); }
          else { state.shake = Math.max(state.shake, 3); sfx.hit(); }
          if (e.hp <= 0) {
            e.alive = false;
            state.kills += 1;
            state.combo += 1;
            state.comboUntil = now + 2500;
            if (state.combo === 5 || state.combo === 10 || state.combo === 20) {
              spawnFloatingText(state.floatingTexts, state.player.x, state.player.y - 36, `COMBO x${state.combo}`, '#22d3ee', 15);
            }
            spawnBurst(state.particles, e.x, e.y, 14, '#ef4444');
            sfx.kill();
            const lr = Math.random();
            if (lr < 0.6) state.pickups.push({ x: e.x, y: e.y, type: 'gold', value: 1 + Math.floor(state.depth / 10) });
            else if (lr < 0.9) state.pickups.push({ x: e.x, y: e.y, type: 'gem', value: 5 });
            else state.pickups.push({ x: e.x, y: e.y, type: 'hp', value: 25 });
          }
        }
      }
      state.slashes = state.slashes.filter(s => now - s.startedAt < s.duration);

      // ── Enemies ───────────────────────────────────────────────────────
      // Spawn at the screen edge in world coords.
      state.spawnCd -= dt;
      const liveCount = state.enemies.filter(e => e.alive).length;
      if (state.spawnCd <= 0 && liveCount < 30) {
        // Try a few angles — bail if every candidate would land inside a wall.
        let sx = 0, sy = 0;
        let placed = false;
        for (let attempt = 0; attempt < 10; attempt++) {
          const a = Math.random() * Math.PI * 2;
          // Vary spawn distance a bit so big rooms still get spawns close.
          const dist = ENEMY_SPAWN_DIST * (0.6 + Math.random() * 0.6);
          sx = state.player.x + Math.cos(a) * dist;
          sy = state.player.y + Math.sin(a) * dist;
          // Spawn point must be on the dungeon floor (not inside walls/void).
          if (!pointInFloor(sx, sy)) continue;
          placed = true; break;
        }
        if (!placed) {
          state.spawnCd = 0.1;
          // skip this spawn
        } else {
        // Type selection: skeleton early, wraith mid, brute deep.
        const r = Math.random();
        const dp = state.depth;
        let type: Enemy['type'] = 'skeleton';
        if (dp > 50 && r < 0.4) type = 'wraith';
        if (dp > 120 && r < 0.18) type = 'brute';
        const stats = type === 'brute'
          ? { hp: 40, r: 22, sp: 70 }
          : type === 'wraith'
          ? { hp: 14, r: 14, sp: 110 }
          : { hp: 8, r: 14, sp: 88 };
        state.enemies.push({
          x: sx, y: sy, vx: 0, vy: 0,
          hp: stats.hp, maxHp: stats.hp,
          r: stats.r, type, alive: true, contactCd: 0,
          knockX: 0, knockY: 0,
        });
        state.spawnCd = Math.max(0.25, 1.1 - state.depth / 400);
        }
      }
      // Despawn far enemies + tick AI.
      for (const e of state.enemies) {
        if (!e.alive) continue;
        e.contactCd = Math.max(0, e.contactCd - dt);
        const dx = state.player.x - e.x, dy = state.player.y - e.y;
        const d = Math.hypot(dx, dy);
        if (d > ENEMY_DESPAWN_DIST) { e.alive = false; continue; }
        const sp = e.type === 'brute' ? 70 : e.type === 'wraith' ? 110 : 88;
        e.vx = (dx / d) * sp;
        e.vy = (dy / d) * sp;
        // Knockback impulse — exp decay each frame; while it's non-trivial
        // the chase velocity is added to it for the position step so a hit
        // visibly slides the enemy backward before they recover.
        e.knockX = (e.knockX || 0) * Math.exp(-realDt * 6);
        e.knockY = (e.knockY || 0) * Math.exp(-realDt * 6);
        if (Math.abs(e.knockX) < 4) e.knockX = 0;
        if (Math.abs(e.knockY) < 4) e.knockY = 0;
        const stepVX = e.vx + e.knockX;
        const stepVY = e.vy + e.knockY;
        // Wraiths phase through walls; skeletons + brutes have to walk around.
        if (e.type === 'wraith') {
          e.x += stepVX * dt;
          e.y += stepVY * dt;
        } else {
          const eWalls = getNearbyWalls(e.x, e.y);
          e.x += stepVX * dt;
          ({ x: e.x, y: e.y } = resolveWallSlide(e.x, e.y, e.r, eWalls));
          e.y += stepVY * dt;
          ({ x: e.x, y: e.y } = resolveWallSlide(e.x, e.y, e.r, eWalls));
        }
        // Contact damage.
        if (d < e.r + PLAYER_R + 2 && e.contactCd <= 0) {
          const dmg = e.type === 'brute' ? 18 : e.type === 'wraith' ? 8 : 6;
          state.hp -= dmg;
          spawnFloatingText(state.floatingTexts, state.player.x, state.player.y - 24, `-${dmg}`, '#ef4444', 13);
          state.shake = Math.max(state.shake, 8);
          state.hitstop = Math.max(state.hitstop, 0.05);
          e.contactCd = 0.7;
          sfx.goalDamage();
          haptic.heavy();
          if (state.hp <= 0) endRun();
        }
      }
      state.enemies = state.enemies.filter(e => e.alive);

      // ── Passive HP regen (Regeneration upgrade) ───────────────────────
      if (state.mods.hpRegen > 0 && state.hp < state.maxHp) {
        state.hp = Math.min(state.maxHp, state.hp + state.mods.hpRegen * dt);
      }

      // ── Pickups — magnetised toward player when close ─────────────────
      const magnetR = 80 + state.mods.magnetBonus;
      for (const p of state.pickups as any[]) {
        const dx = state.player.x - p.x, dy = state.player.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d < magnetR) {
          const pull = 600 / Math.max(20, d);
          p.x += (dx / d) * pull * dt;
          p.y += (dy / d) * pull * dt;
        }
        if (d < PLAYER_R + 10) {
          if (p.type === 'gold') {
            const v = Math.round(p.value * state.mods.goldMul);
            state.gold += v;
            spawnFloatingText(state.floatingTexts, p.x, p.y - 6, `+${v}`, '#fbbf24', 11);
          } else if (p.type === 'gem') {
            const v = Math.round(p.value * state.mods.xpMul);
            state.xp += v;
            spawnFloatingText(state.floatingTexts, p.x, p.y - 6, `+${v} XP`, '#22d3ee', 11);
          } else if (p.type === 'hp') {
            state.hp = Math.min(state.maxHp, state.hp + p.value);
            spawnFloatingText(state.floatingTexts, p.x, p.y - 6, `+${p.value} HP`, '#ef4444', 12);
          }
          (p as any)._collected = true;
          sfx.pickup();
        }
      }
      state.pickups = state.pickups.filter((p: any) => !p._collected);

      // ── Level up — pause game and show the pick-a-buff modal ──────────
      while (state.xp >= state.xpToNext) {
        state.xp -= state.xpToNext;
        state.level += 1;
        state.xpToNext = Math.round(12 * Math.pow(1.18, state.level - 1));
        state.maxHp += 6;
        state.hp = Math.min(state.maxHp, state.hp + 20);   // small heal on lvl
        spawnFloatingText(state.floatingTexts, state.player.x, state.player.y - 36, `LEVEL ${state.level}`, '#22d3ee', 16);
        sfx.levelUp();
        // Open the buff picker — pauses the sim until handlePick fires.
        state.paused = true;
        setPickChoices(pickThree(state.taken));
        break;
      }

      // ── Particles + floating texts ────────────────────────────────────
      for (const p of state.particles) {
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.vx *= 0.94; p.vy *= 0.94;
        p.life -= dt;
      }
      state.particles = state.particles.filter(p => p.life > 0);
      for (const ft of state.floatingTexts) {
        ft.y += ft.vy * dt;
        ft.vy *= 0.94;
        ft.life -= dt;
      }
      state.floatingTexts = state.floatingTexts.filter(ft => ft.life > 0);

      // ── Render ────────────────────────────────────────────────────────
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let shx = 0, shy = 0;
      if (state.shake > 0) {
        shx = (Math.random() - 0.5) * state.shake;
        shy = (Math.random() - 0.5) * state.shake;
        state.shake -= 60 * dt;
        if (state.shake < 0) state.shake = 0;
      }
      ctx.save();
      ctx.translate(shx, shy);

      // Floor.
      drawDungeonFloor(ctx, state.cam, canvas.width, canvas.height);

      // Torches scattered around the world (deterministic — every 4th tile
      // gets a torch with seed-based offset).
      {
        const halfW = canvas.width / 2 + TILE * 2;
        const halfH = canvas.height / 2 + TILE * 2;
        const minTX = Math.floor((state.cam.x - halfW) / TILE);
        const maxTX = Math.ceil((state.cam.x + halfW) / TILE);
        const minTY = Math.floor((state.cam.y - halfH) / TILE);
        const maxTY = Math.ceil((state.cam.y + halfH) / TILE);
        for (let ty = minTY; ty <= maxTY; ty++) {
          for (let tx = minTX; tx <= maxTX; tx++) {
            if ((tx + ty * 7) % 5 !== 0) continue;
            // Only inside dungeon floor — outside is void, no torches there.
            if (!DUNGEON || !DUNGEON.floorTiles.has(`${tx},${ty}`)) continue;
            const seed = tileSeed(tx, ty);
            const wx = tx * TILE + (seed * TILE * 0.6 + TILE * 0.2);
            const wy = ty * TILE + ((seed * 9.3) % 1) * TILE * 0.6 + TILE * 0.2;
            const sp = worldToScreen(wx, wy, state.cam, canvas.width, canvas.height);
            // Glow first.
            const grad = ctx.createRadialGradient(sp.sx, sp.sy - 14 * sp.scale, 0, sp.sx, sp.sy - 14 * sp.scale, 90 * sp.scale);
            grad.addColorStop(0, 'rgba(254,240,138,0.40)');
            grad.addColorStop(0.5, 'rgba(251,146,60,0.20)');
            grad.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = grad;
            ctx.beginPath(); ctx.arc(sp.sx, sp.sy - 14 * sp.scale, 90 * sp.scale, 0, Math.PI * 2); ctx.fill();
            drawTorch(ctx, sp.sx, sp.sy, now, sp.scale);
          }
        }
      }

      // ── Walls ─────────────────────────────────────────────────────────
      // Render walls visible in the camera region. Drawn here so they appear
      // beneath actors that are below them but above the floor; with Y-sort
      // each wall's bottom edge is its sort key so an enemy in front of the
      // wall paints over it correctly.
      const visibleWalls = getAllVisibleWalls(state.cam.x, state.cam.y, canvas.width / 2 + CHUNK, canvas.height / 2 + CHUNK);

      // Y-sorted draw list — walls + pickups + enemies + bolts + player.
      const drawables: Array<{ y: number; render: () => void }> = [];
      for (const w of visibleWalls) {
        drawables.push({ y: w.y + w.h, render: () => drawWall(ctx, w, state.cam, canvas.width, canvas.height) });
      }
      for (const p of state.pickups) {
        const sp = worldToScreen(p.x, p.y, state.cam, canvas.width, canvas.height);
        drawables.push({ y: p.y, render: () => drawPickup(ctx, p, sp.sx, sp.sy, now, sp.scale) });
      }
      for (const e of state.enemies) {
        if (!e.alive) continue;
        const sp = worldToScreen(e.x, e.y, state.cam, canvas.width, canvas.height);
        const lt = nearestTorch(e.x, e.y);
        drawables.push({ y: e.y, render: () => {
          if (e.type === 'wraith') drawWraith(ctx, sp.sx, sp.sy, e.r * sp.scale, now, sp.scale, e.vx, e.vy);
          else if (e.type === 'brute') drawBrute(ctx, sp.sx, sp.sy, e.r * sp.scale, now, lt.dx, lt.dy, lt.dist, sp.scale, e.vx, e.vy);
          else drawSkeleton(ctx, sp.sx, sp.sy, e.r * sp.scale, now, lt.dx, lt.dy, lt.dist, sp.scale, e.vx, e.vy);
          if (e.hp < e.maxHp) {
            const wb = 24 * sp.scale, hb = 3 * sp.scale;
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(sp.sx - wb / 2, sp.sy - e.r * sp.scale - 10, wb, hb);
            ctx.fillStyle = '#22c55e';
            ctx.fillRect(sp.sx - wb / 2, sp.sy - e.r * sp.scale - 10, wb * (e.hp / e.maxHp), hb);
          }
        }});
      }
      // Slashes — drawn on top of their layer at the player's feet Y.
      for (const s of state.slashes) {
        const sp = worldToScreen(s.x, s.y, state.cam, canvas.width, canvas.height);
        drawables.push({ y: s.y + 1, render: () => drawSlash(ctx, sp.sx, sp.sy, sp.scale, s, now) });
      }
      // Player.
      {
        const sp = worldToScreen(state.player.x, state.player.y, state.cam, canvas.width, canvas.height);
        const lt = nearestTorch(state.player.x, state.player.y);
        drawables.push({ y: state.player.y, render: () => drawPlayer(ctx, sp.sx, sp.sy, PLAYER_R * sp.scale, now, state.player.facing, state.player.vx, state.player.vy, state.player.lastDir, sp.scale, lt.dx, lt.dy, lt.dist) });
      }
      drawables.sort((a, b) => a.y - b.y);
      for (const d of drawables) d.render();

      // Particles on top of world.
      for (const p of state.particles) {
        const sp = worldToScreen(p.x, p.y, state.cam, canvas.width, canvas.height);
        ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
        ctx.fillStyle = p.color;
        const sz = p.size * sp.scale;
        ctx.fillRect(sp.sx - sz / 2, sp.sy - sz / 2, sz, sz);
      }
      ctx.globalAlpha = 1;

      // Floating texts.
      for (const ft of state.floatingTexts) {
        const sp = worldToScreen(ft.x, ft.y, state.cam, canvas.width, canvas.height);
        const alpha = Math.min(1, ft.life / ft.maxLife);
        ctx.globalAlpha = alpha;
        ctx.font = `900 ${Math.max(9, ft.fontSize * sp.scale)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#000';
        ctx.fillText(ft.text, sp.sx + 1, sp.sy + 1);
        ctx.fillStyle = ft.color;
        ctx.fillText(ft.text, sp.sx, sp.sy);
        ctx.globalAlpha = 1;
      }

      ctx.restore();

      // ── Fog of war ────────────────────────────────────────────────────
      // The whole arena is lit by default; unexplored chunks get a darkness
      // overlay that ramps up with run depth so the late game gets
      // claustrophobic. Each chunk's overlay is a projected quad so the
      // darkness follows the 2.5D perspective of the floor underneath.
      {
        const d = state.depth;
        // Depth-driven darkness intensity (0..0.92).
        let fog = 0;
        if (d >= 50) {
          if (d < 250) fog = 0.18 + (d - 50) / 200 * 0.30;            // 0.18 → 0.48
          else if (d < 600) fog = 0.48 + (d - 250) / 350 * 0.32;       // 0.48 → 0.80
          else fog = Math.min(0.92, 0.80 + (d - 600) / 400 * 0.12);
        }
        if (fog > 0.01) {
          const halfW = canvas.width / 2 + CHUNK;
          const halfH = canvas.height / 2 + CHUNK;
          const minCX = Math.floor((state.cam.x - halfW) / CHUNK);
          const maxCX = Math.ceil((state.cam.x + halfW) / CHUNK);
          const minCY = Math.floor((state.cam.y - halfH) / CHUNK);
          const maxCY = Math.ceil((state.cam.y + halfH) / CHUNK);
          ctx.fillStyle = `rgba(0,0,0,${fog})`;
          for (let cy = minCY; cy <= maxCY; cy++) {
            for (let cx = minCX; cx <= maxCX; cx++) {
              if (state.explored.has(`${cx},${cy}`)) continue;
              const ox = cx * CHUNK, oy = cy * CHUNK;
              const tl = worldToScreen(ox,         oy,         state.cam, canvas.width, canvas.height);
              const tr = worldToScreen(ox + CHUNK, oy,         state.cam, canvas.width, canvas.height);
              const br = worldToScreen(ox + CHUNK, oy + CHUNK, state.cam, canvas.width, canvas.height);
              const bl = worldToScreen(ox,         oy + CHUNK, state.cam, canvas.width, canvas.height);
              ctx.beginPath();
              ctx.moveTo(tl.sx, tl.sy);
              ctx.lineTo(tr.sx, tr.sy);
              ctx.lineTo(br.sx, br.sy);
              ctx.lineTo(bl.sx, bl.sy);
              ctx.closePath();
              ctx.fill();
            }
          }
        }
      }

      // ── HUD-mirror ────────────────────────────────────────────────────
      if (state.hp !== hp) setHp(Math.max(0, Math.round(state.hp)));
      if (state.maxHp !== maxHp) setMaxHp(state.maxHp);
      if (state.gold !== gold) setGold(state.gold);
      if (state.depth !== depth) setDepth(state.depth);
      if (state.level !== level) setLevel(state.level);

      // ── Minimap render ────────────────────────────────────────────────
      // Drawn to its own offscreen <canvas> in the HUD overlay so it doesn't
      // share the main render context. Shows room + corridor outlines plus
      // the player's position; explored rooms are bright, others dimmed.
      const mm = minimapRef.current;
      if (mm && DUNGEON) {
        const mctx = mm.getContext('2d');
        if (mctx) {
          mctx.clearRect(0, 0, mm.width, mm.height);
          // Compute dungeon bbox to fit minimap.
          let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
          for (const r of DUNGEON.rooms) {
            if (r.x < bx0) bx0 = r.x; if (r.y < by0) by0 = r.y;
            if (r.x + r.w > bx1) bx1 = r.x + r.w; if (r.y + r.h > by1) by1 = r.y + r.h;
          }
          const pad = 6;
          const bw = bx1 - bx0, bh = by1 - by0;
          const sc = Math.min((mm.width - pad * 2) / bw, (mm.height - pad * 2) / bh);
          const offX = (mm.width - bw * sc) / 2 - bx0 * sc;
          const offY = (mm.height - bh * sc) / 2 - by0 * sc;
          // Backdrop.
          mctx.fillStyle = 'rgba(2,6,23,0.85)';
          mctx.fillRect(0, 0, mm.width, mm.height);
          // Corridors first (under rooms).
          mctx.fillStyle = 'rgba(100,116,139,0.55)';
          for (const c of DUNGEON.corridors) {
            mctx.fillRect(offX + c.x * sc, offY + c.y * sc, c.w * sc, c.h * sc);
          }
          // Rooms — colour-coded by type.
          for (const r of DUNGEON.rooms) {
            const colour =
              r.type === 'start'    ? '#22d3ee' :
              r.type === 'boss'     ? '#dc2626' :
              r.type === 'treasure' ? '#fbbf24' :
              r.type === 'shrine'   ? '#a78bfa' :
              r.type === 'shop'     ? '#10b981' :
                                       '#64748b';
            mctx.fillStyle = colour;
            mctx.globalAlpha = state.explored.has(`${Math.floor((r.x + r.w / 2) / CHUNK)},${Math.floor((r.y + r.h / 2) / CHUNK)}`) ? 0.92 : 0.32;
            mctx.fillRect(offX + r.x * sc, offY + r.y * sc, r.w * sc, r.h * sc);
            mctx.globalAlpha = 1;
            mctx.strokeStyle = 'rgba(255,255,255,0.30)';
            mctx.lineWidth = 0.6;
            mctx.strokeRect(offX + r.x * sc, offY + r.y * sc, r.w * sc, r.h * sc);
          }
          // Player.
          mctx.fillStyle = '#fff';
          mctx.beginPath();
          mctx.arc(offX + state.player.x * sc, offY + state.player.y * sc, 2.5, 0, Math.PI * 2);
          mctx.fill();
          mctx.strokeStyle = '#22d3ee';
          mctx.lineWidth = 1;
          mctx.stroke();
        }
      }

      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(raf);
      stopMusic();
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── HUD ──────────────────────────────────────────────────────────────
  const hpPct = maxHp > 0 ? hp / maxHp : 0;
  return (
    <div className="absolute inset-0 select-none" style={{ background: '#020617', overflow: 'hidden' }}>
      <canvas ref={canvasRef} className="absolute inset-0" style={{ touchAction: 'none', display: 'block' }} />

      {/* Top HUD */}
      <div
        className="absolute top-0 left-0 right-0 flex justify-between items-start px-3"
        style={{ paddingTop: 'calc(env(safe-area-inset-top) + 0.4rem)', pointerEvents: 'none' }}
      >
        <button
          onClick={() => { haptic.light(); onExit(); }}
          className="px-3 py-1 text-cyan-200 text-xs font-black tracking-widest border-2 border-cyan-400/50 rounded bg-black/70 active:scale-95"
          style={{ fontFamily: 'Press Start 2P, monospace', fontSize: 9, pointerEvents: 'auto' }}
        >
          ‹ EXIT
        </button>
        <div className="flex items-center gap-2 px-3 py-1 rounded border-2 border-cyan-400/50 bg-black/70 text-yellow-300 font-black tabular-nums" style={{ fontFamily: 'Press Start 2P, monospace', fontSize: 11 }}>
          DEPTH {depth}
        </div>
        <div className="flex items-center gap-1 px-3 py-1 rounded border-2 border-amber-400/50 bg-black/70" style={{ fontFamily: 'Press Start 2P, monospace', fontSize: 11 }}>
          <span className="text-amber-300 font-black tabular-nums">${gold}</span>
        </div>
      </div>

      {/* Minimap — top-right under the HUD, painted by the game loop. */}
      <div
        className="absolute"
        style={{
          top: 'calc(env(safe-area-inset-top) + 3.4rem)',
          right: '0.75rem',
          width: 132,
          height: 132,
          border: '2px solid rgba(34,211,238,0.55)',
          borderRadius: 6,
          background: 'rgba(2,6,23,0.7)',
          boxShadow: '0 0 12px rgba(34,211,238,0.35)',
          pointerEvents: 'none',
        }}
      >
        <canvas ref={minimapRef} width={128} height={128} style={{ width: '100%', height: '100%', display: 'block' }} />
      </div>

      {/* Bottom HUD: HP bar + level */}
      <div
        className="absolute left-0 right-0 px-4 flex flex-col items-center gap-1"
        style={{ bottom: 'calc(env(safe-area-inset-bottom) + 0.6rem)', pointerEvents: 'none' }}
      >
        <div className="flex items-center gap-2 text-red-200" style={{ fontFamily: 'Press Start 2P, monospace', fontSize: 9, letterSpacing: '0.2em' }}>
          <span>LV {level}</span>
          <div className="w-56 h-3 rounded-full bg-black/70 border-2 border-red-400/50 overflow-hidden">
            <div className="h-full" style={{ width: `${hpPct * 100}%`, background: 'linear-gradient(90deg,#ef4444,#fbbf24)' }} />
          </div>
          <span className="tabular-nums">{hp}/{maxHp}</span>
        </div>
      </div>

      {/* Level-up pick-a-buff modal — pauses sim until a choice is made. */}
      {pickChoices && (
        <div
          className="absolute inset-0 flex items-center justify-center px-5"
          style={{ background: 'rgba(2,6,23,0.92)', backdropFilter: 'blur(6px)' }}
        >
          <div className="w-full max-w-sm" style={{ fontFamily: 'Press Start 2P, monospace' }}>
            <div className="text-center mb-3">
              <div className="text-cyan-300 text-xs tracking-widest uppercase" style={{ fontSize: 9, letterSpacing: '0.3em' }}>Level Up</div>
              <h2 className="text-white font-black mt-1" style={{ fontSize: 18, textShadow: '0 0 14px rgba(34,211,238,0.7)', letterSpacing: '0.04em' }}>PICK A BUFF</h2>
            </div>
            <div className="flex flex-col gap-2">
              {pickChoices.map(u => {
                const accent = u.rarity === 'epic' ? '#a855f7' : u.rarity === 'rare' ? '#22d3ee' : '#94a3b8';
                return (
                  <button
                    key={u.id}
                    onClick={() => {
                      const s = stateRef.current;
                      if (!s) return;
                      u.apply(s.mods);
                      s.taken[u.id] = (s.taken[u.id] || 0) + 1;
                      // Hardy bumps max HP — heal to new max so it feels rewarding.
                      if (u.id === 'hardy') {
                        s.maxHp = 100 + s.mods.maxHpBonus + (s.level - 1) * 6;
                        s.hp = s.maxHp;
                      }
                      setPickChoices(null);
                      s.paused = false;
                      haptic.medium();
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg border-2 active:scale-95 transition-transform"
                    style={{
                      borderColor: accent,
                      background: 'linear-gradient(180deg, rgba(15,23,42,0.95), rgba(2,6,23,0.95))',
                      boxShadow: `0 0 16px ${accent}55, inset 0 1px 0 rgba(255,255,255,0.12)`,
                      minHeight: 72,
                    }}
                  >
                    <div className="text-[8px] uppercase tracking-widest" style={{ color: accent }}>{u.rarity}</div>
                    <div className="text-white font-black text-sm tracking-wider mt-0.5">{u.name}</div>
                    <div className="text-gray-300 text-xs mt-0.5">{u.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Death summary */}
      {summary && outcome === 'dead' && (
        <div className="absolute inset-0 flex items-center justify-center px-4" style={{ background: 'radial-gradient(ellipse at center, rgba(15,23,42,0.95), rgba(2,6,23,0.98))', backdropFilter: 'blur(8px)' }}>
          <div className="w-full max-w-sm" style={{ fontFamily: 'Press Start 2P, monospace' }}>
            <div className="text-center mb-4">
              <div className="text-4xl font-black mb-1" style={{ fontSize: 28, color: '#ef4444', textShadow: '0 0 22px rgba(239,68,68,0.7)', letterSpacing: '0.08em' }}>YOU DIED</div>
              <div className="text-cyan-200 text-xs" style={{ fontSize: 9, letterSpacing: '0.25em' }}>THE DUNGEON CONSUMED YOU</div>
            </div>
            <div className="grid grid-cols-2 gap-2 mb-4">
              {([
                ['Depth', summary.depth, bestRef.bestDungeonDepth],
                ['Kills', summary.kills, bestRef.bestDungeonKills],
                ['Gold', summary.gold, bestRef.bestDungeonGold],
                ['Survived', `${Math.floor(summary.survived / 60)}:${(summary.survived % 60).toString().padStart(2, '0')}`, undefined],
              ] as Array<[string, any, any]>).map(([label, value, best]) => {
                const pb = typeof value === 'number' && best != null && value > 0 && value >= best;
                return (
                  <div key={label} className="rounded-md border-2 px-3 py-2 flex flex-col" style={{
                    borderColor: pb ? '#fbbf24' : '#0e7490',
                    background: 'linear-gradient(180deg, rgba(15,23,42,0.92), rgba(2,6,23,0.92))',
                    boxShadow: pb ? '0 0 12px rgba(251,191,36,0.6)' : 'none',
                  }}>
                    <div className="text-[8px] tracking-widest uppercase" style={{ color: pb ? '#fbbf24' : '#67e8f9' }}>{label}{pb && ' PB'}</div>
                    <div className="text-white font-black text-lg tabular-nums leading-tight" style={{ fontSize: 16 }}>{value}</div>
                    {best != null && typeof value === 'number' && <div className="text-gray-400 text-[9px] mt-0.5">Best {best}</div>}
                  </div>
                );
              })}
            </div>
            <div className="flex flex-col gap-2">
              <ArcadeButton variant="cyan" onClick={() => window.location.reload()} className="w-full">▶ DESCEND AGAIN</ArcadeButton>
              <ArcadeButton variant="ghost" onClick={onExit} className="w-full">‹ MENU</ArcadeButton>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main menu + screen router ─────────────────────────────────────────
// ── Classes + character creation ─────────────────────────────────────────
const CLASSES = [
  { id: 'warrior', name: 'WARRIOR', blurb: 'Sword and steel. +HP, +ATK',     atk: 4, def: 3, hp: 30 },
  { id: 'rogue',   name: 'ROGUE',   blurb: 'Quick blade, crits often. +ATK', atk: 6, def: 1, hp: 15 },
  { id: 'mage',    name: 'MAGE',    blurb: 'Slow but mighty. +DEF, +XP',     atk: 3, def: 4, hp: 20 },
] as const;

function CharacterCreation({ onCreate }: { onCreate: () => void }) {
  const [name, setName] = useState('');
  const [klass, setKlass] = useState<typeof CLASSES[number]['id'] | null>(null);
  const create = () => {
    if (!name.trim() || !klass) return;
    const k = CLASSES.find(c => c.id === klass)!;
    const d = loadData();
    d.character = {
      ...d.character,
      name: name.trim().slice(0, 14),
      class: klass,
      level: 1, xp: 0, xpToNext: 50,
      atkBonus: k.atk, defBonus: k.def, hpBonus: k.hp,
      equipment: { weapon: null, armor: null, ring: null },
    };
    d.quests = { activeIds: ['ch1_arrival'], completedIds: [] };
    saveData(d);
    haptic.success();
    onCreate();
  };
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-between px-6"
      style={{
        background: 'radial-gradient(ellipse at center, rgba(15,23,42,0.95), rgba(2,6,23,1))',
        paddingTop: 'calc(env(safe-area-inset-top) + 2.5rem)',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 1.5rem)',
        fontFamily: 'Press Start 2P, monospace',
        overflow: 'hidden',
      }}>
      <div className="text-center">
        <div className="text-cyan-200/70" style={{ fontSize: 9, letterSpacing: '0.32em' }}>CHAPTER I</div>
        <div className="font-black text-cyan-300 mt-2" style={{ fontSize: 22, letterSpacing: '0.14em', textShadow: '0 0 18px rgba(34,211,238,0.55)' }}>
          THE CRYPT AWAITS
        </div>
        <div className="text-cyan-100/55 mt-3 max-w-xs mx-auto" style={{ fontSize: 9, lineHeight: 1.6, letterSpacing: '0.06em' }}>
          A torch in your hand, an oath in your heart.<br/>
          What name shall the dungeon remember?
        </div>
      </div>

      <div className="w-full max-w-xs">
        <label className="text-cyan-300 block mb-1" style={{ fontSize: 9, letterSpacing: '0.3em' }}>NAME</label>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={14}
          placeholder="thy name…"
          className="w-full rounded border-2 px-3 py-2 text-white"
          style={{
            background: 'rgba(2,6,23,0.85)',
            borderColor: '#0e7490',
            fontFamily: 'Press Start 2P, monospace',
            fontSize: 12,
            letterSpacing: '0.1em',
          }}
        />
        <label className="text-cyan-300 block mt-4 mb-2" style={{ fontSize: 9, letterSpacing: '0.3em' }}>CLASS</label>
        <div className="flex flex-col gap-2">
          {CLASSES.map(c => (
            <button
              key={c.id}
              onClick={() => { setKlass(c.id); haptic.light(); }}
              className="text-left px-3 py-2 rounded border-2 active:scale-95 transition-transform"
              style={{
                borderColor: klass === c.id ? '#fbbf24' : '#0e7490',
                background: klass === c.id
                  ? 'linear-gradient(180deg, rgba(251,191,36,0.15), rgba(2,6,23,0.92))'
                  : 'linear-gradient(180deg, rgba(15,23,42,0.92), rgba(2,6,23,0.92))',
                boxShadow: klass === c.id ? '0 0 14px rgba(251,191,36,0.5)' : 'none',
              }}
            >
              <div className="font-black text-white" style={{ fontSize: 13, letterSpacing: '0.1em' }}>{c.name}</div>
              <div className="text-gray-300 mt-1" style={{ fontSize: 9 }}>{c.blurb}</div>
            </button>
          ))}
        </div>
      </div>

      <ArcadeButton variant="cyan" onClick={create} className="w-full max-w-xs">
        ▶ BEGIN THE DELVE
      </ArcadeButton>
    </div>
  );
}

// ── Quest definitions — inline; can move to JSON when chapters grow ────
const QUEST_DEFS: Record<string, { title: string; chapter: string; objective: string; reward: string }> = {
  ch1_arrival: {
    title: 'Arrival at the Crypt',
    chapter: 'I',
    objective: 'Descend to depth 50 in the crypt',
    reward: '50 gold + the next chapter',
  },
  ch1_blooded: {
    title: 'Blooded Steel',
    chapter: 'I',
    objective: 'Slay 30 undead in a single delve',
    reward: '25 gold',
  },
  ch1_relic: {
    title: 'The Lost Relic',
    chapter: 'I',
    objective: 'Survive until the boss room appears',
    reward: '100 gold + a rare ring',
  },
};

// ── Town hub ──────────────────────────────────────────────────────────────
function TownHub({ onPlay, onCharacter, onTavern }: {
  onPlay: () => void;
  onCharacter: () => void;
  onTavern: () => void;
}) {
  const data = loadData();
  const ch = data.character;
  const klass = CLASSES.find(c => c.id === ch.class);
  return (
    <div
      className="absolute inset-0 flex flex-col px-5"
      style={{
        background: 'radial-gradient(ellipse at top, rgba(30,58,138,0.30), rgba(2,6,23,1) 70%)',
        paddingTop: 'calc(env(safe-area-inset-top) + 1rem)',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)',
        fontFamily: 'Press Start 2P, monospace',
        overflow: 'hidden',
      }}
    >
      <div className="flex items-start justify-between">
        <div>
          <div className="text-cyan-200/70" style={{ fontSize: 8, letterSpacing: '0.3em' }}>VILLAGE OF</div>
          <div className="font-black text-cyan-300" style={{ fontSize: 22, letterSpacing: '0.14em', textShadow: '0 0 16px rgba(34,211,238,0.55)' }}>
            ASHWAKE
          </div>
        </div>
        <button
          onClick={onCharacter}
          className="px-3 py-2 rounded border-2 border-cyan-400/60 bg-black/70 text-left active:scale-95"
          style={{ minWidth: 132 }}
        >
          <div className="text-cyan-300" style={{ fontSize: 8, letterSpacing: '0.25em' }}>{klass?.name || '—'}</div>
          <div className="text-white font-black mt-0.5" style={{ fontSize: 12, letterSpacing: '0.06em' }}>{ch.name || '?'}</div>
          <div className="text-amber-300/80 mt-1" style={{ fontSize: 8, letterSpacing: '0.18em' }}>LV {ch.level}</div>
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 mt-6">
        {[
          { id: 'arena',    title: 'ARENA',    sub: 'enter the dungeon', primary: true,  onClick: onPlay,   icon: '⚔' },
          { id: 'tavern',   title: 'TAVERN',   sub: 'quest board',       primary: false, onClick: onTavern, icon: '🍺' },
          { id: 'shop',     title: 'SHOP',     sub: 'gear & potions',    primary: false, onClick: () => alert('TODO: shop'),    icon: '🛒' },
          { id: 'trainer',  title: 'TRAINER',  sub: 'skill upgrades',    primary: false, onClick: () => alert('TODO: trainer'), icon: '🧙' },
          { id: 'journal',  title: 'JOURNAL',  sub: 'lore & records',    primary: false, onClick: () => alert('TODO: journal'), icon: '📜' },
          { id: 'settings', title: 'SETTINGS', sub: 'audio · haptics',   primary: false, onClick: () => alert('TODO: settings'),icon: '⚙' },
        ].map(b => (
          <button
            key={b.id}
            onClick={b.onClick}
            className="rounded-lg border-2 px-3 py-4 text-left active:scale-95 transition-transform"
            style={{
              borderColor: b.primary ? '#fbbf24' : '#0e7490',
              background: b.primary
                ? 'linear-gradient(180deg, rgba(251,191,36,0.18), rgba(2,6,23,0.92))'
                : 'linear-gradient(180deg, rgba(15,23,42,0.92), rgba(2,6,23,0.92))',
              boxShadow: b.primary ? '0 0 18px rgba(251,191,36,0.55)' : '0 0 10px rgba(34,211,238,0.18)',
            }}
          >
            <div style={{ fontSize: 22 }}>{b.icon}</div>
            <div className="font-black text-white mt-1" style={{ fontSize: 13, letterSpacing: '0.1em' }}>{b.title}</div>
            <div className="text-cyan-100/60 mt-1" style={{ fontSize: 8, letterSpacing: '0.18em' }}>{b.sub}</div>
          </button>
        ))}
      </div>

      <div className="mt-auto flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-amber-300 font-black tabular-nums" style={{ fontSize: 14 }}>${data.coins ?? 0}</span>
          <span className="text-amber-200/60" style={{ fontSize: 8, letterSpacing: '0.2em' }}>VAULT</span>
        </div>
        <div className="text-cyan-100/40" style={{ fontSize: 8, letterSpacing: '0.2em' }}>
          DEPTH BEST {data.stats?.bestDungeonDepth ?? 0}
        </div>
      </div>
    </div>
  );
}

// ── Character sheet ───────────────────────────────────────────────────────
function CharacterSheet({ onBack }: { onBack: () => void }) {
  const data = loadData();
  const ch = data.character;
  const klass = CLASSES.find(c => c.id === ch.class);
  return (
    <div className="absolute inset-0 px-5"
      style={{
        background: 'radial-gradient(ellipse at center, rgba(15,23,42,0.95), rgba(2,6,23,1))',
        paddingTop: 'calc(env(safe-area-inset-top) + 1rem)',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)',
        fontFamily: 'Press Start 2P, monospace',
        overflow: 'auto',
      }}>
      <div className="flex justify-between items-start">
        <button
          onClick={onBack}
          className="px-3 py-1 text-cyan-200 border-2 border-cyan-400/50 rounded bg-black/70 active:scale-95"
          style={{ fontSize: 9, letterSpacing: '0.2em' }}
        >‹ TOWN</button>
        <div className="text-amber-300 font-black tabular-nums" style={{ fontSize: 13 }}>${data.coins ?? 0}</div>
      </div>

      <div className="text-center mt-4">
        <div className="text-cyan-300" style={{ fontSize: 9, letterSpacing: '0.3em' }}>{klass?.name || '—'}</div>
        <div className="text-white font-black mt-1" style={{ fontSize: 24, letterSpacing: '0.06em', textShadow: '0 0 14px rgba(34,211,238,0.55)' }}>
          {ch.name || '—'}
        </div>
        <div className="text-amber-300/80 mt-1" style={{ fontSize: 10, letterSpacing: '0.2em' }}>
          LEVEL {ch.level} · {ch.xp}/{ch.xpToNext} XP
        </div>
      </div>

      <div className="mt-6 grid grid-cols-3 gap-2 max-w-xs mx-auto">
        {([
          ['HP',  100 + ch.hpBonus,  '#ef4444'],
          ['ATK', 10  + ch.atkBonus, '#fbbf24'],
          ['DEF', 0   + ch.defBonus, '#22d3ee'],
        ] as Array<[string, number, string]>).map(([label, value, colour]) => (
          <div key={label} className="rounded-md border-2 px-2 py-2 text-center" style={{
            borderColor: colour,
            background: 'linear-gradient(180deg, rgba(15,23,42,0.92), rgba(2,6,23,0.92))',
          }}>
            <div className="tracking-widest uppercase" style={{ color: colour, fontSize: 8 }}>{label}</div>
            <div className="text-white font-black tabular-nums" style={{ fontSize: 16 }}>{value}</div>
          </div>
        ))}
      </div>

      <div className="mt-6 max-w-xs mx-auto">
        <div className="text-cyan-300 mb-2" style={{ fontSize: 9, letterSpacing: '0.3em' }}>EQUIPMENT</div>
        {(['weapon', 'armor', 'ring'] as const).map(slot => (
          <div key={slot} className="flex items-center justify-between rounded border-2 border-cyan-400/30 bg-black/60 px-3 py-2 mb-2">
            <div className="text-cyan-200/70 uppercase" style={{ fontSize: 9, letterSpacing: '0.2em' }}>{slot}</div>
            <div className="text-gray-400" style={{ fontSize: 9, letterSpacing: '0.15em' }}>
              {ch.equipment[slot] ? ch.equipment[slot].name : '— empty —'}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Tavern (quest board) ─────────────────────────────────────────────────
function Tavern({ onBack }: { onBack: () => void }) {
  const data = loadData();
  const activeIds: string[] = data.quests?.activeIds || [];
  const completedIds: string[] = data.quests?.completedIds || [];
  return (
    <div className="absolute inset-0 px-5"
      style={{
        background: 'radial-gradient(ellipse at top, rgba(120,53,15,0.30), rgba(2,6,23,1) 70%)',
        paddingTop: 'calc(env(safe-area-inset-top) + 1rem)',
        paddingBottom: 'calc(env(safe-area-inset-bottom) + 1rem)',
        fontFamily: 'Press Start 2P, monospace',
        overflow: 'auto',
      }}>
      <button
        onClick={onBack}
        className="px-3 py-1 text-cyan-200 border-2 border-cyan-400/50 rounded bg-black/70 active:scale-95 mb-4"
        style={{ fontSize: 9, letterSpacing: '0.2em' }}
      >‹ TOWN</button>
      <div className="text-amber-300" style={{ fontSize: 9, letterSpacing: '0.3em' }}>THE TAVERN</div>
      <div className="text-white font-black mt-1" style={{ fontSize: 20, letterSpacing: '0.14em' }}>QUEST BOARD</div>
      <div className="text-amber-100/55 mt-3 mb-4 max-w-sm" style={{ fontSize: 9, lineHeight: 1.6, letterSpacing: '0.06em' }}>
        The tavernkeeper slides a worn parchment across the bar.
      </div>

      {activeIds.length === 0 && completedIds.length === 0 && (
        <div className="text-gray-400" style={{ fontSize: 9 }}>No quests yet.</div>
      )}
      <div className="flex flex-col gap-2 max-w-md">
        {activeIds.map(id => {
          const q = QUEST_DEFS[id];
          if (!q) return null;
          return (
            <div key={id} className="rounded border-2 border-amber-400/55 bg-black/70 px-3 py-2">
              <div className="flex items-center justify-between">
                <div className="text-amber-300" style={{ fontSize: 8, letterSpacing: '0.25em' }}>CHAPTER {q.chapter}</div>
                <div className="text-cyan-300" style={{ fontSize: 8, letterSpacing: '0.2em' }}>ACTIVE</div>
              </div>
              <div className="text-white font-black mt-1" style={{ fontSize: 12, letterSpacing: '0.08em' }}>{q.title}</div>
              <div className="text-gray-300 mt-1" style={{ fontSize: 9, lineHeight: 1.5 }}>{q.objective}</div>
              <div className="text-amber-200/70 mt-2" style={{ fontSize: 8, letterSpacing: '0.18em' }}>REWARD: {q.reward}</div>
            </div>
          );
        })}
        {completedIds.map(id => {
          const q = QUEST_DEFS[id];
          if (!q) return null;
          return (
            <div key={id} className="rounded border-2 border-gray-600/50 bg-black/50 px-3 py-2 opacity-70">
              <div className="flex items-center justify-between">
                <div className="text-gray-400" style={{ fontSize: 8, letterSpacing: '0.25em' }}>CHAPTER {q.chapter}</div>
                <div className="text-cyan-200/50" style={{ fontSize: 8, letterSpacing: '0.2em' }}>COMPLETED</div>
              </div>
              <div className="text-gray-300 font-black mt-1" style={{ fontSize: 12, letterSpacing: '0.08em' }}>{q.title}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function App() {
  const [screen, setScreen] = useState<'town' | 'game' | 'character' | 'tavern'>('town');
  const [, force] = useState(0);
  const data = loadData();
  // First-launch: character not yet created. Force the creation flow.
  if (!data.character?.class) {
    return <CharacterCreation onCreate={() => force(v => v + 1)} />;
  }
  if (screen === 'game')      return <GameView onExit={() => setScreen('town')} />;
  if (screen === 'character') return <CharacterSheet onBack={() => setScreen('town')} />;
  if (screen === 'tavern')    return <Tavern onBack={() => setScreen('town')} />;
  return (
    <TownHub
      onPlay={() => setScreen('game')}
      onCharacter={() => setScreen('character')}
      onTavern={() => setScreen('tavern')}
    />
  );
}
