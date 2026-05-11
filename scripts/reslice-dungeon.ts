// Re-slice a previously generated character's raw sheets without re-paying
// for fal calls. Reads the 5 raw turnaround/walk PNGs, re-runs the slicer,
// and rebuilds the per-character preview grid.
//
//   npx tsx scripts/reslice-dungeon.ts hero

import sharp from 'sharp';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const charId = process.argv[2];
if (!charId) { console.error('usage: reslice-dungeon.ts <charId>'); process.exit(1); }
const dir = resolve(process.cwd(), 'src/assets/sheets/_candidates/dungeon', charId);

async function sliceN(sheetPath: string, n: number, label: string): Promise<Buffer[]> {
  const sheet = await readFile(sheetPath);
  const meta = await sharp(sheet).metadata();
  const W = meta.width ?? 0, H = meta.height ?? 0;
  const raw = await sharp(sheet).ensureAlpha().raw().toBuffer();
  const colDensity = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let y = 0; y < H; y++) s += raw[(y * W + x) * 4 + 3];
    colDensity[x] = s / 255 / H;
  }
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
  const TH = 0.04;
  const isChar = Array.from(smooth).map(v => v > TH);
  const runs: Array<{ start: number; end: number; mass: number }> = [];
  let inRun = false, start = 0, mass = 0;
  for (let x = 0; x < W; x++) {
    if (isChar[x] && !inRun) { inRun = true; start = x; mass = 0; }
    if (inRun) mass += smooth[x];
    if (!isChar[x] && inRun) { inRun = false; runs.push({ start, end: x, mass }); }
  }
  if (inRun) runs.push({ start, end: W, mass });
  const merged: typeof runs = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < 14) { last.end = r.end; last.mass += r.mass; }
    else merged.push({ ...r });
  }
  let picked: typeof runs = [];
  if (merged.length === 1 && (merged[0].end - merged[0].start) > W * 0.7) {
    const run = merged[0];
    const span = run.end - run.start;
    const cellW = span / n;
    for (let i = 0; i < n; i++) {
      picked.push({
        start: Math.round(run.start + i * cellW),
        end: Math.round(run.start + (i + 1) * cellW),
        mass: run.mass / n,
      });
    }
  } else {
    const expected: number[] = [];
    for (let i = 0; i < n; i++) expected.push(W * (i * 2 + 1) / (n * 2));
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
  picked.sort((a, b) => a.start - b.start);
  console.log(`  [${label}] runs=${runs.length} merged=${merged.length} picked=${picked.length}`);
  const out: Buffer[] = [];
  for (const r of picked) {
    // Use the FULL canvas height to avoid square-crop cropping the
    // character's head or feet. Width is the character run plus a small
    // horizontal pad so cape / sword tips aren't clipped.
    const padX = 24;
    const left = Math.max(0, r.start - padX);
    const right = Math.min(W, r.end + padX);
    const w = right - left;
    out.push(
      await sharp(sheet)
        .extract({ left, top: 0, width: w, height: H })
        .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer()
    );
  }
  return out;
}

const idleCells = await sliceN(join(dir, `${charId}_idle_turnaround.png`), 3, 'idle');
const walkCells: Record<'S' | 'E' | 'N', Buffer[]> = {
  S: await sliceN(join(dir, `${charId}_walk_S.png`), 4, 'walkS'),
  E: await sliceN(join(dir, `${charId}_walk_E.png`), 4, 'walkE'),
  N: await sliceN(join(dir, `${charId}_walk_N.png`), 4, 'walkN'),
};
const idleDirs = ['S', 'E', 'N'];
const walkDirs: Array<'S' | 'E' | 'N'> = ['S', 'E', 'N'];
for (let i = 0; i < idleCells.length; i++) {
  await writeFile(join(dir, `idle_${idleDirs[i]}.png`), idleCells[i]);
}
for (const d of walkDirs) {
  for (let i = 0; i < walkCells[d].length; i++) {
    await writeFile(join(dir, `walk_${d}_${i}.png`), walkCells[d][i]);
  }
}
const FRAME = 256;
const cols = 4, rows = 4;
const composites: sharp.OverlayOptions[] = [];
for (let i = 0; i < idleCells.length; i++) {
  composites.push({
    input: await sharp(idleCells[i]).resize(FRAME, FRAME).png().toBuffer(),
    left: i * FRAME, top: 0,
  });
}
for (let r = 0; r < walkDirs.length; r++) {
  const d = walkDirs[r];
  for (let c = 0; c < walkCells[d].length; c++) {
    composites.push({
      input: await sharp(walkCells[d][c]).resize(FRAME, FRAME).png().toBuffer(),
      left: c * FRAME, top: (r + 1) * FRAME,
    });
  }
}
const preview = await sharp({
  create: { width: FRAME * cols, height: FRAME * rows, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
}).composite(composites).png().toBuffer();
await writeFile(join(dir, `${charId}_full_preview.png`), preview);
console.log(`  → preview: ${join(dir, `${charId}_full_preview.png`)}`);
