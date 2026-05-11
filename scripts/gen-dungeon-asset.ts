// Dungeon-crawler painted asset generator. Uses fal-ai/flux/dev (supports
// negative_prompt) for richer control + birefnet/v2 for background remove.
//
//   npx tsx scripts/gen-dungeon-asset.ts hero
//   npx tsx scripts/gen-dungeon-asset.ts skeleton
//   npx tsx scripts/gen-dungeon-asset.ts wraith
//   npx tsx scripts/gen-dungeon-asset.ts brute
//   npx tsx scripts/gen-dungeon-asset.ts bolt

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

type Asset = { prompt: string; negative: string; size?: { width: number; height: number } };

const ASSETS: Record<string, Asset> = {
  hero: {
    prompt: `Painted concept-art illustration of a heroic armored dungeon crawler hero, viewed from a top-down three-quarter angle as if the camera is tilted forward at thirty degrees, single athletic warrior wearing a sleek tailored dark navy plate-armor suit with electric glowing cyan piping along the seams and a luminous cyan visor slit on the helmet, cyan rim light from behind tinting the silhouette, warm fill light from upper-left, mid-stride determined alert pose with one fist clenched and a glowing cyan magic blade at the hip, intense focused expression, vibrant saturated stylized colors, dramatic dual-key cinematic lighting, soft directional cast shadow under the feet, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades video game and Diablo IV character render, smooth painterly gradients with crisp edge highlights, clean readable iconic silhouette, isolated single character centered, transparent background, no character outline border`,
    negative: `photograph, photo realistic, real photo, 3D render, plastic look, low poly, voxel, blurry, motion blur, jpeg compression, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, big-head proportions, child proportions, two people, multiple characters, team photo, crowd, signature, watermark, autograph, text, letters, logo, brand, badge, ui hud elements, picture frame, gradient background, scenery, grass, dungeon walls, stone floor, sky, ground texture behind, props, gun, modern firearm, low quality, distorted face, deformed anatomy, missing limbs, extra limbs, broken proportions, melted skin, glitch, noise, grain texture, soft focus`,
    size: { width: 1024, height: 1024 },
  },

  skeleton: {
    prompt: `Painted concept-art illustration of an undead skeletal warrior dungeon enemy, viewed from a top-down three-quarter elevated angle camera tilted forward thirty degrees, single bleached pale-bone skeleton with cracked weathered fragments and faint moss-green decay tinting the joints, glowing red pinpoint pupils inside hollow eye sockets, jagged teeth bared in a permanent snarl, jagged rusty iron pauldrons on the shoulders and a tattered dark-grey hooded cloak draped behind, mid-shamble forward pose with one bony hand reaching out hungrily, vibrant stylized colors, dramatic dual-key lighting with cool moonlight rim from behind tinting the bones blue-green and a warm orange torch fill from front, soft directional cast shadow under the feet, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades shade enemy or Diablo Risen Dead, painterly gradients with crisp edge highlights, clean readable menacing silhouette, isolated single creature centered, transparent background, no character outline border`,
    negative: `photograph, real photo of a person, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, cute, friendly, smiling, child proportions, two skeletons, multiple skeletons, group, signature, watermark, text, letters, logo, badge, ui elements, frame, border, scenery, dungeon background, stone wall, sky, grass, ground texture behind, weapon glow, sword, gun, bow, low quality, deformed anatomy, missing limbs, extra limbs, melted features, glitch, noise`,
    size: { width: 1024, height: 1024 },
  },

  wraith: {
    prompt: `Painted concept-art illustration of a translucent ghostly wraith dungeon enemy, viewed from a top-down three-quarter elevated angle camera tilted forward thirty degrees, single hovering ethereal spectre formed from swirling pale-blue mist with the lower body dissolving into wisps and tendrils of fog, two intensely glowing cyan slit eyes burning bright through the mist, faint flowing tattered grave shroud floating around the silhouette, mid-glide forward menacing pose, ominous calm expression, vibrant stylized cool blue and cyan colors, dramatic backlight rim from behind making the wisps glow, deep blue ambient fill, no ground shadow because it floats but a faint cyan glow patch below it, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades shade or Hollow Knight ghost enemy, smooth volumetric gradients with crisp glowing edge highlights, clean readable iconic silhouette, isolated single creature centered, transparent background, no character outline border`,
    negative: `photograph, real ghost photo, 3D render, plastic, low poly, voxel, blurry low resolution, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime cute, manga, chibi, super deformed, friendly cute ghost, child proportions, two ghosts, multiple wraiths, group, signature, watermark, text, letters, logo, badge, ui elements, frame, border, scenery, dungeon background, stone wall, sky, grass, full ground shadow, body fully solid, weapon, sword, low quality, deformed face, melted, glitch, noise`,
    size: { width: 1024, height: 1024 },
  },

  brute: {
    prompt: `Painted concept-art illustration of a colossal armored brute boss-class dungeon enemy, viewed from a top-down three-quarter elevated angle camera tilted forward thirty degrees, single hulking massive broad-shouldered male monster with deep crimson skin and brushed dark steel armor plating riveted on the shoulders forearms and shins, a thick studded iron skull-themed crown sitting on his bald head with three sharp upright spikes glowing softly red, glowing pure red eyes burning beneath the crown, planted heavy weight-forward intimidating stance with both massive clenched fists at his sides and chin tucked low, vibrant stylized colors, dramatic dual-key lighting with deep red rim glow from behind and warm gold fill light from the upper-front catching the armor edges, heavy soft shadow pooled under his planted feet conveying weight, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades bossfight art and Brawl Stars heavyweight characters, painterly gradients with crisp edge highlights, clean readable powerful iconic silhouette, isolated single creature centered, transparent background, no character outline border`,
    negative: `photograph, real photo of a person, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, child proportions, slim build, skinny, two brutes, multiple monsters, team, group, signature, watermark, text, letters, logo, ui elements, frame, border, scenery, dungeon background, stone wall, sky, ground behind, ranged weapon, gun, bow, sword, low quality, deformed face, broken anatomy, missing limbs, extra limbs, melted, glitch, noise`,
    size: { width: 1024, height: 1024 },
  },

  bolt: {
    prompt: `Painted illustration of a magical glowing cyan energy bolt projectile, viewed from the side at eye level, elongated arrow-like shape with a bright sharp white-hot core and a soft glowing cyan halo around it, faint trailing wisps of energy streaming behind to suggest motion, sharp tapered tip facing right, polished AAA game-icon concept-art quality, painterly soft shading with bright additive glow, vibrant saturated cyan and white, clean readable iconic silhouette, isolated single object centered, transparent background, no shadow on ground, no outline border`,
    negative: `photograph, photo of real lightning, 3D render, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro sprite, anime cute, chibi, multiple bolts, person holding bolt, hands, character, signature, watermark, text, brand, logo, badge, frame, border, gradient background, scenery, dungeon, sky, wall, ground, shadow underneath, fire, ice, decorative effects, low quality, deformed shape, melted, glitch`,
    size: { width: 1024, height: 1024 },
  },
};

const id = process.argv[2];
if (!id || !ASSETS[id]) {
  console.error('Usage: npx tsx scripts/gen-dungeon-asset.ts <hero|skeleton|wraith|brute|bolt>');
  process.exit(1);
}
const asset = ASSETS[id];

console.log(`[dungeon/${id}] generating with flux/dev + negative prompts…`);
const result = await fal.subscribe('fal-ai/flux/dev', {
  input: {
    prompt: asset.prompt,
    negative_prompt: asset.negative,
    image_size: asset.size ?? { width: 1024, height: 1024 },
    num_inference_steps: 28,
    num_images: 1,
    guidance_scale: 4.0,
    enable_safety_checker: true,
  },
  logs: false,
});
const url = (result.data as any)?.images?.[0]?.url;
if (!url) { console.error('no image url:', result); process.exit(1); }

console.log(`  bg-remove via birefnet…`);
let finalUrl = url;
try {
  const cut = await fal.subscribe('fal-ai/birefnet/v2', {
    input: { image_url: url },
    logs: false,
  });
  const cutUrl = (cut.data as any)?.image?.url ?? (cut.data as any)?.images?.[0]?.url;
  if (cutUrl) finalUrl = cutUrl;
  else console.log('  bg-remove returned no url, keeping original');
} catch (e: any) {
  console.log('  bg-remove failed, keeping original:', e?.message ?? e);
}

const png = await fetch(finalUrl).then(r => r.arrayBuffer());
const outDir = resolve(process.cwd(), 'src/assets/sheets/_candidates/dungeon');
await mkdir(outDir, { recursive: true });
const outPath = join(outDir, `${id}_v1.png`);
await writeFile(outPath, Buffer.from(png));
console.log(`  saved: ${outPath} (${(png.byteLength / 1024).toFixed(1)} KB)`);
