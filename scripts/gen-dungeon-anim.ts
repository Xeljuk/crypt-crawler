// Unified animation pipeline. For each character we run TWO turnaround calls
// (one idle + one walk-cycle per direction), then auto-slice with the
// alpha-density bounding-box detector. Output is a per-direction sheet
// containing { idle, walk1, walk2, walk3 } that the runtime samples by
// (direction, frame).
//
//   npx tsx scripts/gen-dungeon-anim.ts hero
//   npx tsx scripts/gen-dungeon-anim.ts skeleton
//   npx tsx scripts/gen-dungeon-anim.ts wraith
//   npx tsx scripts/gen-dungeon-anim.ts brute
//
// Outputs to src/assets/sheets/_candidates/dungeon/<charId>/
//   - <charId>_idle_turnaround.png  (4 directions, raw)
//   - <charId>_walk_S.png   (4 walk frames, raw)
//   - <charId>_walk_E.png
//   - <charId>_walk_N.png
//   - <charId>_walk_W.png
//   - idle_S.png, idle_E.png, idle_N.png, idle_W.png  (sliced individuals)
//   - walk_S_0.png .. walk_S_3.png  (sliced individuals)
//   - ...
//   - <charId>_full_preview.png  (5 rows × 4 cols visualisation)

import { fal } from '@fal-ai/client';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import sharp from 'sharp';

function loadDotEnv() {
  const envPath = resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const text = readFileSync(envPath, 'utf-8');
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}
loadDotEnv();
if (!process.env.FAL_KEY) { console.error('FAL_KEY missing'); process.exit(1); }
fal.config({ credentials: process.env.FAL_KEY });

type Spec = { canonical: string; negative: string };
const SPECS: Record<string, Spec> = {
  hero: {
    canonical:
      `one specific armored dungeon-crawler hero character: athletic male warrior in a sleek tailored dark navy plate-armor suit with electric glowing cyan piping along every armor seam, a pointed dark navy helmet with a horizontal luminous cyan visor slit, glowing cyan magic short-sword at the right hip, dark flowing cape, identical kit colors and proportions and helmet shape across every figure, painterly Hades-meets-Diablo art style with vibrant saturated colors and dramatic dual-key cinematic lighting`,
    negative:
      `photograph, photo realistic, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime line drawing, manga, chibi, super deformed, child proportions, signature, watermark, text, letters, logo, ui hud elements, picture frame, gradient background, scenery, dungeon walls, sky, ground texture, hood up, varying armor color between cells, varying helmet shape, different characters, more than four figures, five figures, six figures, low quality, distorted face, deformed anatomy, missing limbs, extra limbs, melted, glitch, noise`,
  },
  skeleton: {
    canonical:
      `one specific undead skeletal warrior dungeon enemy character: bleached pale-bone skeleton with cracked weathered fragments and faint moss-green decay tinting the joints, hollow eye sockets glowing with pinpoint red pupils, jagged bared teeth, rusty iron pauldrons on the shoulders, tattered dark-grey hooded cloak draped behind, identical bone color decay tint and proportions and cloak across every figure, painterly Hades-meets-Diablo art style`,
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, chibi, super deformed, cute, friendly, smiling, varying skeletons, multiple skeleton designs, more than four figures, five figures, signature, watermark, text, ui elements, frame, border, scenery, dungeon background, weapon, gun, low quality, deformed anatomy, missing limbs, extra limbs, melted, glitch`,
  },
  wraith: {
    canonical:
      `one specific ghostly wraith dungeon enemy character: translucent ethereal hovering spectre formed from swirling pale-blue mist, lower body fully dissolving into wisps and tendrils of fog, two intensely glowing cyan slit eyes burning bright through the mist, faint flowing tattered grave shroud floating around the silhouette, identical mist colors and shroud and eye glow across every figure, painterly Hades-meets-Hollow-Knight ghost art style`,
    negative:
      `photograph, real ghost photo, 3D render, plastic, low poly, voxel, blurry, jpeg, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime cute, chibi, super deformed, friendly cute ghost, varying wraiths, more than four figures, five figures, signature, watermark, text, ui elements, frame, border, scenery, dungeon background, body fully solid, weapon, low quality, deformed face, melted, glitch`,
  },
  brute: {
    canonical:
      `one specific colossal armored brute boss dungeon enemy character: hulking massive broad-shouldered male monster with deep crimson skin and brushed dark steel armor plating riveted on the shoulders forearms and shins, a thick studded iron skull-themed crown sitting on his bald head with three sharp upright spikes glowing softly red, glowing pure red eyes burning beneath the crown, identical crimson skin and armor and crown across every figure, painterly Hades-meets-Brawl-Stars heavyweight art style`,
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, chibi, super deformed, child proportions, slim build, skinny, varying brutes, more than four figures, five figures, signature, watermark, text, ui elements, frame, border, scenery, dungeon background, ranged weapon, gun, low quality, deformed face, broken anatomy, missing limbs, extra limbs, melted, glitch`,
  },
};

const charId = process.argv[2];
if (!charId || !SPECS[charId]) {
  console.error('Usage: npx tsx scripts/gen-dungeon-anim.ts <hero|skeleton|wraith|brute>');
  process.exit(1);
}
const spec = SPECS[charId];

// ── Generation ───────────────────────────────────────────────────────────

async function generate(prompt: string, w: number, h: number): Promise<Buffer> {
  const result = await fal.subscribe('fal-ai/flux/dev', {
    input: {
      prompt,
      negative_prompt: spec.negative,
      image_size: { width: w, height: h },
      num_inference_steps: 32,
      num_images: 1,
      guidance_scale: 5.0,
      enable_safety_checker: true,
    },
    logs: false,
  });
  const url = (result.data as any)?.images?.[0]?.url;
  if (!url) throw new Error(`no image: ${JSON.stringify(result)}`);
  let cutUrl = url;
  try {
    const cut = await fal.subscribe('fal-ai/birefnet/v2', { input: { image_url: url }, logs: false });
    cutUrl = (cut.data as any)?.image?.url ?? (cut.data as any)?.images?.[0]?.url ?? url;
  } catch {}
  return Buffer.from(await fetch(cutUrl).then(r => r.arrayBuffer()));
}

// 3-direction turnaround. Left side will be the mirror of right at runtime,
// so we only generate down (S), right (E), up (N).
const idlePrompt =
  `Painted 3-view character turnaround model sheet of ${spec.canonical}. ` +
  `EXACTLY three figures only, evenly spaced left to right with identical vertical scale. ` +
  `Cell 1 (leftmost): figure rotated 0 degrees, FRONT VIEW, facing the camera viewer, both feet pointing toward viewer, full chest plate visible, both eyes through visor visible. ` +
  `Cell 2 (middle): figure rotated 90 degrees clockwise, RIGHT-SIDE PROFILE, body fully turned to the right, only the right side visible from camera, classic side-scroller pose with sword arm toward right edge of frame. ` +
  `Cell 3 (rightmost): figure rotated 180 degrees, BACK VIEW, character facing fully away from camera, only back of helmet and back of armor and back of cape visible, no front face visible. ` +
  `All three figures show the EXACT SAME character with identical kit, identical helmet, identical proportions, identical colors. ` +
  `Industry-standard concept-art turnaround sheet. Each figure standing alert idle pose. Clean transparent background between figures. NO text, NO labels, NO arrows, NO fourth figure, NO duplicate figures.`;

function walkPrompt(dirId: string, dirText: string) {
  return (
    `Painted 4-frame walk-cycle animation sprite strip of ${spec.canonical}. ` +
    `EXACTLY four frames only, evenly spaced left to right with identical vertical scale. ` +
    `All four frames show the EXACT SAME character from the SAME ${dirText}. The character moves through a full walk cycle from left to right: ` +
    `Frame 1: contact pose with the LEFT foot planted forward and the right foot trailing back. ` +
    `Frame 2: passing pose with the right leg lifted and crossing past the left leg, mid-stride. ` +
    `Frame 3: contact pose with the RIGHT foot planted forward and the left foot trailing back. ` +
    `Frame 4: passing pose with the left leg lifted and crossing past the right leg, mid-stride. ` +
    `All four frames show identical character with identical kit, identical helmet, identical proportions, identical colors — only the legs and arms swing through the walk cycle. ` +
    `Industry-standard 2D animation walk-cycle sprite strip. Clean transparent background between frames. NO text, NO labels, NO arrows.`
  );
}

// 3 directions only. Left at runtime is the right strip flipped horizontally.
const DIRS = [
  { id: 'S', text: 'FRONT VIEW (the character is facing directly toward the camera viewer, body angle 0 degrees, both legs visible alternating below the body, full face and chest plate visible in every frame)' },
  { id: 'E', text: 'RIGHT-SIDE PROFILE VIEW (the character body is fully turned to the right at 90 degrees clockwise, only the right side of the body visible from the camera, classic side-scroller walk pose with one leg crossing past the other in profile)' },
  { id: 'N', text: 'BACK VIEW (the character is facing fully away from the camera, body angle 180 degrees, only the back of the helmet armor and cape visible in every frame, no front face visible, both legs visible alternating below the body)' },
];

console.log(`[dungeon/${charId}] generating 3-view idle + 3 walk strips in parallel…`);
const [idleSheet, walkS, walkE, walkN] = await Promise.all([
  generate(idlePrompt, 1536, 512),
  ...DIRS.map(d => generate(walkPrompt(d.id, d.text), 2048, 512)),
]);

const outDir = resolve(process.cwd(), 'src/assets/sheets/_candidates/dungeon', charId);
await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, `${charId}_idle_turnaround.png`), idleSheet);
await writeFile(join(outDir, `${charId}_walk_S.png`), walkS);
await writeFile(join(outDir, `${charId}_walk_E.png`), walkE);
await writeFile(join(outDir, `${charId}_walk_N.png`), walkN);
console.log(`  → wrote 4 raw sheets (W direction is mirrored from E at runtime)`);

// ── Slice a horizontal strip into N cells via alpha-density bounding-box.
async function sliceN(sheet: Buffer, n: number, prefix: string): Promise<Buffer[]> {
  const meta = await sharp(sheet).metadata();
  const W = meta.width ?? 0, H = meta.height ?? 0;
  if (!W || !H) throw new Error('bad meta');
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
  const isChar: boolean[] = Array.from(smooth).map(v => v > TH);
  const runs: Array<{ start: number; end: number; mass: number }> = [];
  let inRun = false, start = 0, mass = 0;
  for (let x = 0; x < W; x++) {
    if (isChar[x] && !inRun) { inRun = true; start = x; mass = 0; }
    if (inRun) mass += smooth[x];
    if (!isChar[x] && inRun) { inRun = false; runs.push({ start, end: x, mass }); }
  }
  if (inRun) runs.push({ start, end: W, mass });
  // Merge close runs.
  const merged: typeof runs = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end < 14) { last.end = r.end; last.mass += r.mass; }
    else merged.push({ ...r });
  }
  // Pick N closest to expected cell centres.
  const expected: number[] = [];
  for (let i = 0; i < n; i++) expected.push(W * (i * 2 + 1) / (n * 2));
  const picked: typeof runs = [];
  // Fallback: if only one big run that spans >70% of the canvas, the model
  // glued the figures together. Split that run into n equal sub-cells.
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
  console.log(`  [${prefix}] runs=${runs.length} merged=${merged.length} picked=${picked.length}`);
  // Use the FULL canvas height to avoid cropping the head/feet. Width is the
  // character run plus horizontal padding so capes/sword tips aren't clipped.
  const out: Buffer[] = [];
  const padX = 24;
  for (const r of picked) {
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

const idleCells = await sliceN(idleSheet, 3, 'idle');
const walkCells: Record<'S' | 'E' | 'N', Buffer[]> = {
  S: await sliceN(walkS, 4, 'walkS'),
  E: await sliceN(walkE, 4, 'walkE'),
  N: await sliceN(walkN, 4, 'walkN'),
};

// Save individual sliced frames. Idle has only 3 directions (S, E, N).
const idleDirs = ['S', 'E', 'N'];
for (let i = 0; i < idleCells.length; i++) {
  await writeFile(join(outDir, `idle_${idleDirs[i]}.png`), idleCells[i]);
}
const walkDirs: Array<'S' | 'E' | 'N'> = ['S', 'E', 'N'];
for (const d of walkDirs) {
  for (let i = 0; i < walkCells[d].length; i++) {
    await writeFile(join(outDir, `walk_${d}_${i}.png`), walkCells[d][i]);
  }
}

// Big preview: 4 rows × 4 cols (idle has 3 cells in row 0, then 3 walk rows
// with 4 walk frames each).
const FRAME = 256;
const cols = 4, rows = 4;
const previewBg = sharp({
  create: { width: FRAME * cols, height: FRAME * rows, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
});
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
const preview = await previewBg.composite(composites).png().toBuffer();
await writeFile(join(outDir, `${charId}_full_preview.png`), preview);
console.log(`  → preview: ${join(outDir, `${charId}_full_preview.png`)}`);
