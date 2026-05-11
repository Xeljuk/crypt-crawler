// Shared haptic helper for menu screens. Game.tsx defines its own local
// version that is settings-aware; this file is a smaller wrapper that
// just fires Capacitor haptics directly. Errors swallowed because the
// browser fallback (web) is a no-op.

// @ts-nocheck
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';

let enabled = true;
export const setHapticsEnabled = (on: boolean) => { enabled = on; };

export const haptic = {
  light:     () => { if (enabled) Haptics.impact({ style: ImpactStyle.Light }).catch(() => {}); },
  medium:    () => { if (enabled) Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {}); },
  heavy:     () => { if (enabled) Haptics.impact({ style: ImpactStyle.Heavy }).catch(() => {}); },
  selection: () => { if (enabled) Haptics.selectionStart().then(() => Haptics.selectionEnd()).catch(() => {}); },
  success:   () => { if (enabled) Haptics.notification({ type: NotificationType.Success }).catch(() => {}); },
  error:     () => { if (enabled) Haptics.notification({ type: NotificationType.Error }).catch(() => {}); },
};
