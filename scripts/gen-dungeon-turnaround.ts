// Character turnaround sheet — single fal call asks flux/dev to render
// the same character from FOUR cardinal angles in one wide image. This
// matches how anime / game studios produce model sheets, and lets the
// model handle rotation naturally instead of fighting img2img's front-view
// bias.
//
//   npx tsx scripts/gen-dungeon-turnaround.ts hero
//   npx tsx scripts/gen-dungeon-turnaround.ts skeleton
//   npx tsx scripts/gen-dungeon-turnaround.ts wraith
//   npx tsx scripts/gen-dungeon-turnaround.ts brute

import { fal } from '@fal-ai/client';
import { writeFile, mkdir } from 'node:fs/promises';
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
      `one specific armored dungeon-crawler hero character: athletic male warrior in a sleek tailored dark navy plate-armor suit with electric glowing cyan piping along every armor seam, a pointed dark navy helmet with a horizontal luminous cyan visor slit, glowing cyan magic short-sword at the right hip, identical kit colors and proportions and helmet shape across every view, painterly Hades-meets-Diablo art style with vibrant saturated colors and dramatic dual-key lighting`,
    negative:
      `photograph, photo realistic, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime line drawing, manga, chibi, super deformed, child proportions, signature, watermark, text, letters, logo, ui hud elements, picture frame, gradient background, scenery, dungeon walls, sky, ground texture, hood up, varying armor color between cells, varying helmet shape between cells, different characters, low quality, distorted face, deformed anatomy, missing limbs, extra limbs, melted, glitch, noise, soft focus`,
  },
  skeleton: {
    canonical:
      `one specific undead skeletal warrior dungeon enemy character: bleached pale-bone skeleton with cracked weathered fragments and faint moss-green decay tinting the joints, hollow eye sockets glowing with pinpoint red pupils, jagged bared teeth, rusty iron pauldrons on the shoulders, tattered dark-grey hooded cloak draped behind, identical bone color decay tint and proportions and cloak across every view, painterly Hades-meets-Diablo art style with vibrant stylized cool moonlight rim and warm torch fill`,
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, cute, friendly, smiling, child proportions, varying skeletons, multiple skeleton designs, signature, watermark, text, ui elements, frame, border, scenery, dungeon background, stone wall, sky, ground texture, weapon, gun, low quality, deformed anatomy, missing limbs, extra limbs, melted, glitch, noise`,
  },
  wraith: {
    canonical:
      `one specific ghostly wraith dungeon enemy character: translucent ethereal hovering spectre formed from swirling pale-blue mist, lower body fully dissolving into wisps and tendrils of fog, two intensely glowing cyan slit eyes burning bright through the mist, faint flowing tattered grave shroud floating around the silhouette, identical mist colors and shroud and eye glow across every view, painterly Hades-meets-Hollow-Knight ghost art style with vibrant cool blue and cyan colors and dramatic backlight rim`,
    negative:
      `photograph, real ghost photo, 3D render, plastic, low poly, voxel, blurry low resolution, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime cute, manga, chibi, super deformed, friendly cute ghost, child proportions, varying wraiths, signature, watermark, text, ui elements, frame, border, scenery, dungeon background, stone wall, sky, full ground shadow, body fully solid, weapon, low quality, deformed face, melted, glitch, noise`,
  },
  brute: {
    canonical:
      `one specific colossal armored brute boss-class dungeon enemy character: hulking massive broad-shouldered male monster with deep crimson skin and brushed dark steel armor plating riveted on the shoulders forearms and shins, a thick studded iron skull-themed crown sitting on his bald head with three sharp upright spikes glowing softly red, glowing pure red eyes burning beneath the crown, identical crimson skin and armor and crown across every view, painterly Hades-meets-Brawl-Stars heavyweight art style with deep red rim and warm gold fill light`,
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, child proportions, slim build, skinny, varying brutes, multiple monsters, team, group, signature, watermark, text, ui elements, frame, border, scenery, dungeon background, stone wall, sky, ground behind, ranged weapon, gun, sword, low quality, deformed face, broken anatomy, missing limbs, extra limbs, melted, glitch, noise`,
  },
};

const charId = process.argv[2];
if (!charId || !SPECS[charId]) {
  console.error('Usage: npx tsx scripts/gen-dungeon-turnaround.ts <hero|skeleton|wraith|brute>');
  process.exit(1);
}
const spec = SPECS[charId];

// One wide image holding all 4 views. flux/dev natively supports up to
// ~2048x1024; we stage the request at 2048x512 for a clean horizontal strip.
const prompt =
  `Painted 4-view character turnaround model sheet of ${spec.canonical}. ` +
  `The image is exactly 4 cells wide, evenly spaced left to right, no borders or text labels between cells. ` +
  `Cell 1 (leftmost): FRONT VIEW — character facing directly at the camera, chest plate visible, full face front. ` +
  `Cell 2: RIGHT SIDE PROFILE — character body fully turned 90 degrees clockwise, only the right side of the body visible, full profile. ` +
  `Cell 3: BACK VIEW — character facing fully away, back of helmet and cape visible, NO front face visible. ` +
  `Cell 4 (rightmost): LEFT SIDE PROFILE — character body fully turned 90 degrees counterclockwise, only the left side visible, full profile. ` +
  `All 4 cells show the EXACT SAME character with identical kit, identical helmet, identical proportions and identical colors. ` +
  `Industry-standard concept-art turnaround sheet layout. ` +
  `Each character standing alert idle pose. Clean transparent background between cells.`;

console.log(`[dungeon/${charId}] generating turnaround sheet at 2048x512…`);
const result = await fal.subscribe('fal-ai/flux/dev', {
  input: {
    prompt,
    negative_prompt: spec.negative,
    image_size: { width: 2048, height: 512 },
    num_inference_steps: 32,
    num_images: 1,
    guidance_scale: 5.0,
    enable_safety_checker: true,
  },
  logs: false,
});
const url = (result.data as any)?.images?.[0]?.url;
if (!url) { console.error('no image url:', result); process.exit(1); }

console.log(`  bg-remove via birefnet…`);
let cutUrl = url;
try {
  const cut = await fal.subscribe('fal-ai/birefnet/v2', { input: { image_url: url }, logs: false });
  cutUrl = (cut.data as any)?.image?.url ?? (cut.data as any)?.images?.[0]?.url ?? url;
} catch {}
const sheetBuf = Buffer.from(await fetch(cutUrl).then(r => r.arrayBuffer()));

const outDir = resolve(process.cwd(), 'src/assets/sheets/_candidates/dungeon', charId);
await mkdir(outDir, { recursive: true });
const sheetPath = join(outDir, `${charId}_turnaround.png`);
await writeFile(sheetPath, sheetBuf);
console.log(`  → sheet: ${sheetPath} (${(sheetBuf.byteLength / 1024).toFixed(0)} KB)`);

// Slice the strip into 4 individual 512x512 frames so the runtime can sample
// any direction independently.
const meta = await sharp(sheetBuf).metadata();
const cellW = Math.floor((meta.width ?? 2048) / 4);
const cellH = meta.height ?? 512;
const dirs = ['S', 'E', 'N', 'W'];
for (let i = 0; i < 4; i++) {
  const cell = await sharp(sheetBuf)
    .extract({ left: i * cellW, top: 0, width: cellW, height: cellH })
    .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer();
  await writeFile(join(outDir, `idle_${dirs[i]}.png`), cell);
}
console.log('  → sliced 4 cells into idle_{S,E,N,W}.png');
