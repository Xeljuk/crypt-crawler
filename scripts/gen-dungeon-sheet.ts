// Generate an animated sprite sheet for a dungeon character. Produces 4
// individual painted frames in parallel (idle, breath, step-A, step-B) using
// fal-ai/flux/dev with strong negative prompts, runs each through
// birefnet/v2 for transparent cut-out, then stitches them with sharp into a
// single horizontal sheet (2048x512, each frame 512x512).
//
//   npx tsx scripts/gen-dungeon-sheet.ts hero
//   npx tsx scripts/gen-dungeon-sheet.ts skeleton
//   npx tsx scripts/gen-dungeon-sheet.ts wraith
//   npx tsx scripts/gen-dungeon-sheet.ts brute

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

// Each character has a strong canonical character description that is reused
// in every pose prompt. Pose-specific clauses follow. The negative prompt is
// shared across all 4 frames of a character.
type CharSpec = {
  canonical: string;     // identity description repeated in every pose
  poses: { id: string; pose: string }[];
  negative: string;
};

const CHARACTERS: Record<string, CharSpec> = {
  hero: {
    canonical:
      `Painted concept-art illustration of one specific armored dungeon-crawler hero character: athletic male warrior in a sleek tailored dark navy plate-armor suit with electric glowing cyan piping along every armor seam, a pointed dark navy helmet with a horizontal luminous cyan visor slit, cyan rim light from behind tinting silhouette, warm golden fill light from upper-left, glowing cyan magic short-sword at the right hip, identical kit colors and proportions and helmet shape across every illustration, viewed from a top-down three-quarter angle camera tilted forward thirty degrees, vibrant saturated stylized colors, dramatic dual-key lighting, soft directional shadow under the feet, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades and Diablo IV character art, smooth painterly gradients with crisp edge highlights, clean readable iconic silhouette, isolated single character centered on a blank scene, transparent background, no character outline border`,
    poses: [
      { id: 'idle',    pose: 'standing alert idle pose with both feet planted shoulder-width apart, one fist clenched at the side and the other hand resting on the cyan magic sword pommel, straight focused stance, calm expression' },
      { id: 'breath',  pose: 'standing alert idle pose but slightly raised onto the toes mid-breath inhale, chest puffed out a touch and shoulders lifted, both feet planted, calm focused expression' },
      { id: 'stepA',   pose: 'mid-walk pose with the left foot stepping forward and right arm swinging back slightly, body weight shifting forward, alert determined expression' },
      { id: 'stepB',   pose: 'mid-walk pose with the right foot stepping forward and left arm swinging back slightly, body weight shifting forward, alert determined expression' },
    ],
    negative:
      `photograph, photo realistic, real photo of a person, 3D render, plastic look, low poly, voxel, blurry, motion blur on character, jpeg compression artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, big-head proportions, child proportions, two people, multiple characters, team photo, crowd, signature, watermark, autograph, text, letters, logo, brand, badge, ui hud elements, picture frame, gradient background, scenery, dungeon walls, sky, grass, ground texture behind character, props, modern firearm, low quality, distorted face, deformed anatomy, missing limbs, extra limbs, broken proportions, melted skin, glitch, noise, grain texture, soft focus`,
  },

  skeleton: {
    canonical:
      `Painted concept-art illustration of one specific undead skeletal warrior dungeon enemy character: bleached pale-bone skeleton with cracked weathered fragments and faint moss-green decay tinting the joints, hollow eye sockets glowing with pinpoint red pupils, jagged bared teeth, rusty iron pauldrons on the shoulders, tattered dark-grey hooded cloak draped behind, identical bone color and decay tint and proportions and cloak across every illustration, viewed from a top-down three-quarter angle camera tilted forward thirty degrees, vibrant stylized colors, dramatic dual-key lighting with cool moonlight rim from behind tinting bones blue-green and warm orange torch fill from front, soft directional cast shadow under the feet, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades shade or Diablo Risen Dead, painterly gradients with crisp edge highlights, clean readable menacing silhouette, isolated single creature centered on a blank scene, transparent background, no character outline border`,
    poses: [
      { id: 'idle',    pose: 'standing menacing idle pose with both bony feet planted, one skeletal hand outstretched hungrily and the other slack at the side' },
      { id: 'breath',  pose: 'standing menacing idle pose with shoulders lifted and skull tilted slightly upward as if drawing a rattling breath, hands at sides' },
      { id: 'stepA',   pose: 'mid-shamble forward pose with the left foot dragged forward and the right outstretched bony hand reaching, hungry lurch' },
      { id: 'stepB',   pose: 'mid-shamble forward pose with the right foot dragged forward and the left outstretched bony hand reaching, hungry lurch' },
    ],
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, cute, friendly, smiling, child proportions, two skeletons, multiple skeletons, group, team, signature, watermark, text, letters, logo, badge, ui elements, frame, border, scenery, dungeon background, stone wall, sky, grass, ground texture behind, weapon glow, sword, gun, bow, low quality, deformed anatomy, missing limbs, extra limbs, melted features, glitch, noise`,
  },

  wraith: {
    canonical:
      `Painted concept-art illustration of one specific ghostly wraith dungeon enemy character: translucent ethereal hovering spectre formed from swirling pale-blue mist, lower body fully dissolving into wisps and tendrils of fog, two intensely glowing cyan slit eyes burning bright through the mist, faint flowing tattered grave shroud floating around the silhouette, identical mist colors and shroud and eye glow across every illustration, viewed from a top-down three-quarter angle camera tilted forward thirty degrees, vibrant stylized cool blue and cyan colors, dramatic backlight rim from behind making wisps glow, deep blue ambient fill, no ground shadow because it floats but a faint cyan glow patch beneath, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades shade or Hollow Knight ghost enemy, smooth volumetric gradients with crisp glowing edge highlights, clean readable iconic silhouette, isolated single creature centered on a blank scene, transparent background, no character outline border`,
    poses: [
      { id: 'idle',    pose: 'hovering still in place with shroud drifting slightly, eyes locked forward menacingly' },
      { id: 'breath',  pose: 'hovering still in place but expanded slightly with mist puffed wider as if inhaling spirit energy, eyes brighter' },
      { id: 'stepA',   pose: 'mid-glide forward pose drifting toward the viewer, shroud trailing behind on the left' },
      { id: 'stepB',   pose: 'mid-glide forward pose drifting toward the viewer, shroud trailing behind on the right' },
    ],
    negative:
      `photograph, real ghost photo, 3D render, plastic, low poly, voxel, blurry low resolution, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime cute, manga, chibi, super deformed, friendly cute ghost, child proportions, two ghosts, multiple wraiths, group, signature, watermark, text, letters, logo, badge, ui elements, frame, border, scenery, dungeon background, stone wall, sky, grass, full ground shadow, body fully solid, weapon, sword, low quality, deformed face, melted, glitch, noise`,
  },

  brute: {
    canonical:
      `Painted concept-art illustration of one specific colossal armored brute boss-class dungeon enemy character: hulking massive broad-shouldered male monster with deep crimson skin and brushed dark steel armor plating riveted on the shoulders forearms and shins, a thick studded iron skull-themed crown sitting on his bald head with three sharp upright spikes glowing softly red, glowing pure red eyes burning beneath the crown, identical crimson skin and armor and crown across every illustration, viewed from a top-down three-quarter angle camera tilted forward thirty degrees, vibrant stylized colors, dramatic dual-key lighting with deep red rim glow from behind and warm gold fill light from upper-front catching armor edges, heavy soft shadow pooled under planted feet, polished AAA studio concept-art quality, painterly atmospheric look reminiscent of Hades bossfight art and Brawl Stars heavyweight characters, painterly gradients with crisp edge highlights, clean readable powerful iconic silhouette, isolated single creature centered on a blank scene, transparent background, no character outline border`,
    poses: [
      { id: 'idle',    pose: 'standing planted heavy intimidating stance with both massive clenched fists at his sides and chin tucked low' },
      { id: 'breath',  pose: 'standing planted heavy stance with shoulders lifted high mid-roar inhale, mouth slightly open showing rage' },
      { id: 'stepA',   pose: 'mid-stomp forward pose with the left foot heavily planted forward and right fist drawn back ready to swing' },
      { id: 'stepB',   pose: 'mid-stomp forward pose with the right foot heavily planted forward and left fist drawn back ready to swing' },
    ],
    negative:
      `photograph, real photo, 3D render, plastic, low poly, voxel, blurry, jpeg artifacts, pixelated, pixel art, 8-bit, 16-bit, retro pixel sprite, anime, manga, chibi, super deformed, child proportions, slim build, skinny, two brutes, multiple monsters, team, group, signature, watermark, text, letters, logo, ui elements, frame, border, scenery, dungeon background, stone wall, sky, ground behind, ranged weapon, gun, bow, sword, low quality, deformed face, broken anatomy, missing limbs, extra limbs, melted, glitch, noise`,
  },
};

const charId = process.argv[2];
if (!charId || !CHARACTERS[charId]) {
  console.error('Usage: npx tsx scripts/gen-dungeon-sheet.ts <hero|skeleton|wraith|brute>');
  process.exit(1);
}
const spec = CHARACTERS[charId];

console.log(`[dungeon/${charId}] generating 4 poses in parallel via flux/dev…`);

async function makeFrame(poseId: string, poseText: string): Promise<Buffer> {
  const prompt = `${spec.canonical}. The pose for this frame: ${poseText}.`;
  const result = await fal.subscribe('fal-ai/flux/dev', {
    input: {
      prompt,
      negative_prompt: spec.negative,
      image_size: { width: 1024, height: 1024 },
      num_inference_steps: 28,
      num_images: 1,
      guidance_scale: 4.0,
      enable_safety_checker: true,
    },
    logs: false,
  });
  const url = (result.data as any)?.images?.[0]?.url;
  if (!url) throw new Error(`no image for ${poseId}: ${JSON.stringify(result)}`);
  let cutUrl = url;
  try {
    const cut = await fal.subscribe('fal-ai/birefnet/v2', { input: { image_url: url }, logs: false });
    cutUrl = (cut.data as any)?.image?.url ?? (cut.data as any)?.images?.[0]?.url ?? url;
  } catch {}
  const buf = Buffer.from(await fetch(cutUrl).then(r => r.arrayBuffer()));
  console.log(`  [${poseId}] ${(buf.byteLength / 1024).toFixed(0)} KB`);
  return buf;
}

const frames = await Promise.all(spec.poses.map(p => makeFrame(p.id, p.pose)));

// Save individual frames + a stitched horizontal sheet (2048x512).
const outDir = resolve(process.cwd(), 'src/assets/sheets/_candidates/dungeon', charId);
await mkdir(outDir, { recursive: true });
for (let i = 0; i < frames.length; i++) {
  const id = spec.poses[i].id;
  await writeFile(join(outDir, `${id}.png`), frames[i]);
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
const sheetPath = join(outDir, `${charId}_sheet.png`);
await writeFile(sheetPath, composite);
console.log(`  → sheet: ${sheetPath} (${(composite.byteLength / 1024).toFixed(0)} KB)`);
