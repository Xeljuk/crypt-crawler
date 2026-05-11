// @ts-nocheck
// UI icon helper. Looks up a transparent-bg PNG in src/assets/ui/, renders
// with crisp pixel scaling. Falls back to an emoji when the asset isn't on
// disk yet, so HUD doesn't break while we generate more icons.
//
// Usage:
//   <UiIcon name="heart" size={20} fallback="❤" />

const UI_URL_MAP: Record<string, string> = (() => {
  let mods: Record<string, string> | null = null;
  try {
    mods = (import.meta as any).glob('./assets/ui/*.png', {
      eager: true,
      query: '?url',
      import: 'default',
    }) as Record<string, string>;
  } catch {
    return {};
  }
  if (!mods) return {};
  const out: Record<string, string> = {};
  for (const [path, url] of Object.entries(mods)) {
    const m = path.match(/\/([^\/]+)\.png$/);
    if (m) out[m[1]] = url;
  }
  return out;
})();

export const uiIconUrl = (name: string): string | null => UI_URL_MAP[name] ?? null;

export function UiIcon({ name, size = 16, fallback = null, className = '', style = {} }) {
  const url = uiIconUrl(name);
  if (url) {
    return (
      <img
        src={url}
        alt={name}
        className={className}
        style={{
          width: size,
          height: size,
          objectFit: 'contain',
          imageRendering: 'pixelated',
          display: 'inline-block',
          verticalAlign: 'middle',
          ...style,
        }}
      />
    );
  }
  if (!fallback) return null;
  return (
    <span
      className={className}
      style={{
        fontSize: size * 0.85,
        lineHeight: 1,
        display: 'inline-block',
        verticalAlign: 'middle',
        ...style,
      }}
    >
      {fallback}
    </span>
  );
}
