# Crypt Crawler

Endless 2.5D dungeon crawler — Vampire-Survivors-style auto-attack RPG with painted
sprites, procedural dungeon graph, melee sword slash, and slowly escalating fog of war.

Forked off the `dungeon-crawler` branch of the original `arcade-shooter` repo so the
gameplay code can grow without dragging the legacy football arcade along.

## Running

```bash
npm install
npm run dev          # local web preview
npm run build        # produces dist/
```

iOS (Capacitor):

```bash
npx cap add ios      # one-time
npm run ios:sync     # build + sync to ios/App
npm run ios:run      # open Xcode workspace
```

## Asset generation (optional)

Painted sprites and stone textures are generated through `fal.ai`. Drop your key in
`.env`:

```
FAL_KEY=your_key_here
```

Then per character / texture:

```bash
npx tsx scripts/gen-dungeon-anim.ts hero        # idle + walk turnaround sheet
npx tsx scripts/gen-dungeon-anim.ts skeleton
npx tsx scripts/gen-dungeon-anim.ts wraith
npx tsx scripts/gen-dungeon-anim.ts brute
npx tsx scripts/gen-wall-texture.ts             # stone top + side textures
npx tsx scripts/reslice-dungeon.ts hero         # re-slice without re-paying
```

Outputs land in `src/assets/sheets/_candidates/` (gitignored). Move the cleaned ones
into `src/assets/sprites/dungeon/<char>/`.

## Code map

- `src/App.tsx` — the entire game (movement, combat, dungeon gen, render)
- `src/dungeonAudio.ts` — procedural Web-Audio music + SFX
- `src/haptics.ts` — Capacitor haptic wrapper
- `src/storage.ts` — localStorage persistence for run records + settings
- `src/ArcadeUi.tsx`, `src/UiIcon.tsx` — shared button + icon primitives
- `src/assets/sprites/dungeon/` — painted character + wall textures

## Status

See git log for what's working. The current build has:

- Grid-based procedural dungeon (rooms + corridors + validation)
- 3-direction hero with procedural walk animation
- Melee sword slash with combo chain + knockback
- Painted skeleton / wraith / brute enemies
- Fog of war that ramps with depth
- Level-up pick-a-buff modal (14 upgrades)
- Minimap HUD
- Music + SFX
