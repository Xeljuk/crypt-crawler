// @ts-nocheck
import { UiIcon } from './UiIcon';
import { haptic } from './haptics';

// Wrap any onClick so menu buttons fire a light haptic tap on press.
// `disabled` callers still skip the buzz. Errors swallowed silently
// because Web sees haptic.light() as a no-op anyway.
const withMenuHaptic = (cb) => cb
  ? (e) => { try { haptic.light(); } catch {} cb(e); }
  : undefined;

export const STAT_ICON_MAP = {
  maxHp: 'maxhp',
  fireRate: 'firerate',
  ballSpeed: 'target',
  moveSpeed: 'agility',
  coinMultiplier: 'coingain',
  magnetRange: 'magnet',
  luckyDrops: 'ad_gift',
  startingShield: 'shield',
};

export function ArcadeScreen({ children, className = '', style = {} }) {
  return (
    <div className={`arcade-screen absolute inset-0 flex flex-col ${className}`} style={style}>
      {children}
    </div>
  );
}

export function CoinPill({ value = 0, className = '' }) {
  return (
    <div className={`arcade-coin-pill ${className}`}>
      <UiIcon name="coin" size={18} fallback="coin" />
      <span>{value}</span>
    </div>
  );
}

export function ArcadeHeader({ title, subtitle = '', onBack, coins = null, right = null, onTitleClick }) {
  const TitleTag = onTitleClick ? 'button' : 'div';
  return (
    <div className="arcade-topbar">
      <button onClick={withMenuHaptic(onBack)} className="arcade-back-button" aria-label="back">
        <span className="arcade-back-chevron">‹</span>
        <span>BACK</span>
      </button>
      <div className="arcade-title-stack">
        <TitleTag
          onClick={withMenuHaptic(onTitleClick)}
          className={onTitleClick ? 'arcade-title arcade-title-action' : 'arcade-title'}
        >
          {title}
        </TitleTag>
        {subtitle && <div className="arcade-subtitle">{subtitle}</div>}
      </div>
      <div className="arcade-header-right">
        {coins != null ? <CoinPill value={coins} /> : right || <div className="arcade-header-spacer" />}
      </div>
    </div>
  );
}

export function ArcadeButton({ children, variant = 'ghost', className = '', onClick, ...props }) {
  return (
    <button
      className={`arcade-button arcade-button-${variant} ${className}`}
      onClick={withMenuHaptic(onClick)}
      {...props}
    >
      {children}
    </button>
  );
}

export function ArcadePanel({ children, className = '', style = {} }) {
  return (
    <div className={`arcade-panel ${className}`} style={style}>
      {children}
    </div>
  );
}

export function ArcadeIconTile({ name, fallback, accent = '#22d3ee', className = '' }) {
  return (
    <div className={`arcade-icon-tile ${className}`} style={{ '--accent': accent }}>
      <UiIcon name={name} size={34} fallback={fallback} />
    </div>
  );
}

export function ArcadeProgress({ value = 0, accent = '#22d3ee', className = '' }) {
  const pct = Math.max(0, Math.min(100, value));
  return (
    <div className={`arcade-progress ${className}`}>
      <div className="arcade-progress-fill" style={{ width: `${pct}%`, '--accent': accent }} />
    </div>
  );
}
