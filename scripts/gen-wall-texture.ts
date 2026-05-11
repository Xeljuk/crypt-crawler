// Two painted stone-wall textures for the dungeon crawler — one looked-down
// "top cap" and one front "face". Both target seamless tiling but we accept
// some seam wobble since walls are short, broken segments.
//
//   npx tsx scripts/gen-wall-texture.ts

import { fal } from '@fal-ai/client';
import { writeFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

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

const TEXTURES = {
  top: {
    prompt:
      `Painted seamless tileable texture of the top cap of an ancient dungeon stone wall, viewed from directly above looking straight down, weathered cool grey limestone blocks arranged in a tight irregular running-bond pattern, dark mortar grooves between bricks, faint moss tufts and cracks scattered evenly across the stones, UNIFORM ambient lighting from above with NO single bright light source and NO directional shadows, every region of the image equally lit so the texture can tile without visible seams, painterly Hades-meets-Diablo art style with rich detail and vibrant texture, no border, no text, seamless edges for horizontal and vertical tiling, full 1024x1024 PNG covering the entire frame`,
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, character, person, monster, weapon, ui element, frame, border, gradient background, transparent areas, watermark, signature, text, letters, logo, brand, candle, torch, lantern, fire, single bright light source, hotspot, directional shadow, sun, vignette, dramatic lighting, low quality, distorted, noise, glitch`,
  },
  side: {
    prompt:
      `Painted seamless tileable texture of the front face of an ancient dungeon stone wall, viewed straight-on at eye level, vertically stacked weathered grey limestone bricks in a slightly irregular bond pattern, deep dark mortar shadows between rows, scattered cracks and chipped corners, faint moss growth at the bottom edge, warm torchlight glow catching the upper edges of the topmost bricks in pale orange, painterly Hades-meets-Diablo art style with rich texture detail, no border, no text, seamless edges for horizontal tiling, full 1024x256 PNG covering the entire frame`,
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, character, person, monster, weapon, ui element, frame, border, gradient background, transparent areas, watermark, signature, text, letters, logo, brand, low quality, distorted, noise, glitch`,
  },
};

async function generate(spec: { prompt: string; negative: string }, w: number, h: number, label: string): Promise<Buffer> {
  console.log(`[wall/${label}] generating ${w}x${h}…`);
  const result = await fal.subscribe('fal-ai/flux/dev', {
    input: {
      prompt: spec.prompt,
      negative_prompt: spec.negative,
      image_size: { width: w, height: h },
      num_inference_steps: 32,
      num_images: 1,
      guidance_scale: 4.5,
      enable_safety_checker: true,
    },
    logs: false,
  });
  const url = (result.data as any)?.images?.[0]?.url;
  if (!url) throw new Error(`no image: ${JSON.stringify(result)}`);
  const buf = Buffer.from(await fetch(url).then(r => r.arrayBuffer()));
  console.log(`  [${label}] ${(buf.byteLength / 1024).toFixed(0)} KB`);
  return buf;
}

const outDir = resolve(process.cwd(), 'src/assets/sprites/dungeon/walls');
await mkdir(outDir, { recursive: true });
const [top, side] = await Promise.all([
  generate(TEXTURES.top,  1024, 1024, 'top'),
  generate(TEXTURES.side, 1024, 256,  'side'),
]);
await writeFile(join(outDir, 'stone_top.png'),  top);
await writeFile(join(outDir, 'stone_side.png'), side);
console.log('  → done');
