// Auto-slice a turnaround sheet by detecting non-transparent character
// columns. Equal-division is unreliable because flux/dev never places the
// characters at perfectly even X intervals. We scan the alpha channel for
// vertical "character columns" and segment by gaps.
//
//   npx tsx scripts/slice-turnaround.ts <path-to-png>
//   npx tsx scripts/slice-turnaround.ts src/assets/sheets/_candidates/dungeon/hero/hero_turnaround.png

import sharp from 'sharp';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, basename, extname, join } from 'node:path';

const inputPath = process.argv[2];
if (!inputPath) {
  console.error('Usage: npx tsx scripts/slice-turnaround.ts <path-to-png>');
  process.exit(1);
}
const absPath = resolve(process.cwd(), inputPath);
const buf = await readFile(absPath);

const meta = await sharp(buf).metadata();
const W = meta.width ?? 0;
const H = meta.height ?? 0;
if (!W || !H) { console.error('bad image meta'); process.exit(1); }

console.log(`[slice] ${absPath} (${W}x${H})`);

// Read raw RGBA bytes.
const raw = await sharp(buf).ensureAlpha().raw().toBuffer();
// raw layout: y * W * 4 + x * 4 + {R, G, B, A}.

// Per-column alpha density (0..1).
const colDensity = new Float32Array(W);
for (let x = 0; x < W; x++) {
  let sum = 0;
  for (let y = 0; y < H; y++) sum += raw[(y * W + x) * 4 + 3];
  colDensity[x] = sum / 255 / H;
}

// Smooth with a small moving average so single-pixel transparent gaps inside
// a character (e.g. between legs) don't break the segmentation.
const smooth = new Float32Array(W);
const RAD = 6;
for (let x = 0; x < W; x++) {
  let s = 0, n = 0;
  for (let dx = -RAD; dx <= RAD; dx++) {
    const xi = x + dx;
    if (xi >= 0 && xi < W) { s += colDensity[xi]; n++; }
  }
  smooth[x] = s / n;
}

// Threshold: columns where smoothed density exceeds the noise floor are
// "character", everything below is gap.
const TH = 0.04;
const isChar: boolean[] = Array.from(smooth).map(v => v > TH);

// Find contiguous character runs.
const runs: Array<{ start: number; end: number; mass: number }> = [];
let inRun = false;
let start = 0;
let mass = 0;
for (let x = 0; x < W; x++) {
  if (isChar[x] && !inRun) { inRun = true; start = x; mass = 0; }
  if (inRun) mass += smooth[x];
  if (!isChar[x] && inRun) { inRun = false; runs.push({ start, end: x, mass }); }
}
if (inRun) runs.push({ start, end: W, mass });

// Merge runs that are very close (< 14 px apart) and whose combined width
// stays within a normal sprite — handles the case where a hand or cape
// hangs slightly away from the body and is detected as a separate run.
const MERGE_GAP = 14;
const merged: typeof runs = [];
for (const r of runs) {
  const last = merged[merged.length - 1];
  if (last && r.start - last.end < MERGE_GAP) {
    last.end = r.end;
    last.mass += r.mass;
  } else {
    merged.push({ ...r });
  }
}

console.log(`  detected ${merged.length} character runs`);
merged.forEach((r, i) => console.log(`    [${i}] x=${r.start}..${r.end} (${r.end - r.start}px, mass=${r.mass.toFixed(1)})`));

if (merged.length !== 4) {
  console.warn(`  ⚠ expected 4 runs, got ${merged.length}. Resolving.`);
  const picked: typeof runs = [];
  // Single big run (figures glued together) → split into 4 equal sub-cells.
  if (merged.length === 1 && (merged[0].end - merged[0].start) > W * 0.7) {
    const run = merged[0];
    const span = run.end - run.start;
    const cellW = span / 4;
    for (let i = 0; i < 4; i++) {
      picked.push({
        start: Math.round(run.start + i * cellW),
        end: Math.round(run.start + (i + 1) * cellW),
        mass: run.mass / 4,
      });
    }
  } else {
    // Cluster to expected cell centres.
    const expected = [W * 1/8, W * 3/8, W * 5/8, W * 7/8];
    for (const ex of expected) {
      let best = -1, bestD = Infinity;
      for (let i = 0; i < merged.length; i++) {
        if (picked.includes(merged[i])) continue;
        const cx = (merged[i].start + merged[i].end) / 2;
        const d = Math.abs(cx - ex);
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) picked.push(merged[best]);
    }
  }
  merged.length = 0;
  merged.push(...picked);
  merged.sort((a, b) => a.start - b.start);
}

// For each run, build a square crop centered on the character region. Pad
// so character has ~10% margin on each side.
const dirs = ['S', 'E', 'N', 'W'];
const outDir = dirname(absPath);
const stem = basename(absPath, extname(absPath));
for (let i = 0; i < merged.length; i++) {
  const r = merged[i];
  const cw = r.end - r.start;
  const ch = H;
  // Make a square that fits the larger of width/height with 10% padding.
  const side = Math.ceil(Math.max(cw, ch) * 1.12);
  // Centre the crop on the character's vertical centre and run centre.
  // Compute vertical mass for accurate centre Y.
  let vsum = 0, vmass = 0;
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let x = r.start; x < r.end; x++) s += raw[(y * W + x) * 4 + 3];
    vsum += s * y;
    vmass += s;
  }
  const cyMass = vmass > 0 ? vsum / vmass : H / 2;
  const cxRun = (r.start + r.end) / 2;
  const left = Math.max(0, Math.round(cxRun - side / 2));
  const top = Math.max(0, Math.round(cyMass - side / 2));
  const w = Math.min(side, W - left);
  const h = Math.min(side, H - top);
  const cell = await sharp(buf)
    .extract({ left, top, width: w, height: h })
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  const cellPath = join(outDir, `idle_${dirs[i] ?? `${i}`}.png`);
  await writeFile(cellPath, cell);
  console.log(`  → ${cellPath}`);
}

// Also write a preview strip showing all 4 cells side-by-side for review.
const cells = await Promise.all(dirs.slice(0, merged.length).map(d => readFile(join(outDir, `idle_${d}.png`))));
const FRAME = 512;
const composite = await sharp({
  create: { width: FRAME * cells.length, height: FRAME, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite(cells.map((c, i) => ({ input: c, left: i * FRAME, top: 0 })))
  .png()
  .toBuffer();
const previewPath = join(outDir, `${stem}_sliced_preview.png`);
await writeFile(previewPath, composite);
console.log(`  → preview: ${previewPath}`);
