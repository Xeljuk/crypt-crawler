// Directional idle sprite sheet — keeps character identity locked across
// all frames by running fal-ai/flux/dev/image-to-image with a single
// canonical reference image instead of independent generations. Strength
// stays moderate so the pose can change but the kit, helmet, colors stay.
//
//   npx tsx scripts/gen-dungeon-directional.ts hero
//   npx tsx scripts/gen-dungeon-directional.ts skeleton
//   npx tsx scripts/gen-dungeon-directional.ts wraith
//   npx tsx scripts/gen-dungeon-directional.ts brute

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

type Spec = { canonicalText: string; negative: string; canonicalPath: string };

const SPECS: Record<string, Spec> = {
  hero: {
    canonicalPath: 'src/assets/sheets/_candidates/dungeon/hero_v1.png',
    canonicalText:
      `Painted concept-art illustration of one specific armored dungeon-crawler hero character: athletic male warrior in a sleek tailored dark navy plate-armor suit with electric glowing cyan piping along every armor seam, a pointed dark navy helmet with a horizontal luminous cyan visor slit, glowing cyan magic short-sword, identical kit colors and proportions and helmet shape across every illustration, vibrant saturated stylized colors, dramatic dual-key cinematic lighting, soft directional shadow under the feet, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades and Diablo IV character art, smooth painterly gradients with crisp edge highlights, clean readable iconic silhouette, isolated single character centered, transparent background, no character outline border`,
    negative:
      `photograph, photo realistic, real photo, 3D render, plastic look, low poly, voxel, blurry, motion blur, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, big-head proportions, child proportions, two people, multiple characters, signature, watermark, text, letters, logo, ui hud elements, frame, border, gradient background, scenery, dungeon walls, sky, ground texture behind, hood up, different armor color, low quality, distorted face, deformed anatomy, missing limbs, extra limbs, melted skin, glitch, noise`,
  },
};

const charId = process.argv[2];
if (!charId || !SPECS[charId]) {
  console.error('Usage: npx tsx scripts/gen-dungeon-directional.ts <hero|skeleton|wraith|brute>');
  process.exit(1);
}
const spec = SPECS[charId];

// Read + upload canonical to fal storage so we can reference it via URL in
// the image-to-image call.
const canonicalBuf = await readFile(resolve(process.cwd(), spec.canonicalPath));
const canonicalFile = new File([new Uint8Array(canonicalBuf)], `${charId}_canonical.png`, { type: 'image/png' });
console.log(`[dungeon/${charId}] uploading canonical reference…`);
const canonicalUrl = await fal.storage.upload(canonicalFile);
console.log(`  ref url: ${canonicalUrl}`);

// 4 cardinal directions — each runs as img2img against the same canonical.
// Aggressive directional cues describe what's visible / hidden so the model
// actually rotates the character instead of keeping the canonical front.
const DIRECTIONS = [
  { id: 'S', text: 'FRONT VIEW pose facing directly toward the camera, chest plate fully visible, both eyes visible through the cyan visor slit, shoulders square to viewer, both feet pointing toward the camera' },
  { id: 'E', text: 'RIGHT-SIDE PROFILE VIEW pose with the body fully turned 90 degrees clockwise, only the right side of the body visible from the camera, the chest plate is NOT visible, only one shoulder and one leg in profile, the cyan visor slit shown from the side, sword arm extended toward the right edge of the frame' },
  { id: 'N', text: 'BACK VIEW pose with the character facing fully away from the camera, the back of the helmet and the cape and the back of the armor visible, NO chest plate visible, NO face visible, the back of the cyan piping running down the spine of the armor, both feet pointing away from camera' },
  { id: 'W', text: 'LEFT-SIDE PROFILE VIEW pose with the body fully turned 90 degrees counterclockwise, only the left side of the body visible from the camera, the chest plate is NOT visible, only one shoulder and one leg in profile, the cyan visor slit shown from the side, sword arm extended toward the left edge of the frame' },
];

async function makeFrame(dirId: string, dirText: string): Promise<Buffer> {
  const prompt = `${spec.canonicalText}. Pose for this frame: ${dirText}. Same character as the reference image, identical armor kit, identical helmet, identical colors, identical proportions.`;
  const result = await fal.subscribe('fal-ai/flux/dev/image-to-image', {
    input: {
      prompt,
      negative_prompt: spec.negative,
      image_url: canonicalUrl,
      strength: 0.82,
      num_inference_steps: 32,
      num_images: 1,
      guidance_scale: 5.0,
      enable_safety_checker: true,
    },
    logs: false,
  });
  const url = (result.data as any)?.images?.[0]?.url;
  if (!url) throw new Error(`no image for ${dirId}: ${JSON.stringify(result)}`);
  let cutUrl = url;
  try {
    const cut = await fal.subscribe('fal-ai/birefnet/v2', { input: { image_url: url }, logs: false });
    cutUrl = (cut.data as any)?.image?.url ?? (cut.data as any)?.images?.[0]?.url ?? url;
  } catch {}
  const buf = Buffer.from(await fetch(cutUrl).then(r => r.arrayBuffer()));
  console.log(`  [${dirId}] ${(buf.byteLength / 1024).toFixed(0)} KB`);
  return buf;
}

console.log(`[dungeon/${charId}] generating 4 directional idle frames in parallel…`);
const frames = await Promise.all(DIRECTIONS.map(d => makeFrame(d.id, d.text)));

const outDir = resolve(process.cwd(), 'src/assets/sheets/_candidates/dungeon', charId);
await mkdir(outDir, { recursive: true });
for (let i = 0; i < frames.length; i++) {
  await writeFile(join(outDir, `idle_${DIRECTIONS[i].id}.png`), frames[i]);
}

const FRAME = 512;
const composite = await sharp({
  create: { width: FRAME * frames.length, height: FRAME, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
})
  .composite(await Promise.all(frames.map(async (buf, i) => ({
    input: await sharp(buf).resize(FRAME, FRAME, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer(),
    left: i * FRAME,
    top: 0,
  }))))
  .png()
  .toBuffer();
const sheetPath = join(outDir, `${charId}_idle_4dir.png`);
await writeFile(sheetPath, composite);
console.log(`  → sheet: ${sheetPath} (${(composite.byteLength / 1024).toFixed(0)} KB)`);
