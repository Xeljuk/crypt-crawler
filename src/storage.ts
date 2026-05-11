// @ts-nocheck
// Tiny localStorage wrapper for persistent meta (gold + best-run stats).
const KEY = 'cryptCrawler.v1';

const defaultData = () => ({
  coins: 0,
  totalCoinsEarned: 0,
  // Persistent character — created on first launch, levels up between runs.
  character: {
    name: '',
    class: null as null | 'warrior' | 'rogue' | 'mage',
    level: 1,
    xp: 0,
    xpToNext: 50,
    // Permanent stat bonuses from levelups + meta upgrades.
    atkBonus: 0,
    defBonus: 0,
    hpBonus: 0,
    // Equipped gear (placeholders until shop/loot lands).
    equipment: {
      weapon: null as any,
      armor:  null as any,
      ring:   null as any,
    },
  },
  // Quest log — story-driven objectives that span runs.
  quests: {
    activeIds: [] as string[],
    completedIds: [] as string[],
  },
  stats: {
    totalKills: 0,
    totalRuns: 0,
    longestSurvival: 0,
    bestDungeonDepth: 0,
    bestDungeonGold: 0,
    bestDungeonKills: 0,
  },
  settings: {
    sfxOn: true,
    musicOn: true,
    hapticsOn: true,
  },
});

export const loadData = () => {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultData();
    const parsed = JSON.parse(raw);
    const d = defaultData();
    return {
      ...d,
      ...parsed,
      character: {
        ...d.character,
        ...(parsed.character || {}),
        equipment: { ...d.character.equipment, ...((parsed.character && parsed.character.equipment) || {}) },
      },
      quests: { ...d.quests, ...(parsed.quests || {}) },
      stats: { ...d.stats, ...(parsed.stats || {}) },
      settings: { ...d.settings, ...(parsed.settings || {}) },
    };
  } catch {
    return defaultData();
  }
};

export const saveData = (data) => {
  try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
};

export const updateData = (mutator) => {
  const data = loadData();
  mutator(data);
  saveData(data);
};
