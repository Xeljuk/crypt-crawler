// @ts-nocheck
// Tiny localStorage wrapper for persistent meta (gold + best-run stats).
const KEY = 'cryptCrawler.v1';

const defaultData = () => ({
  coins: 0,
  totalCoinsEarned: 0,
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
