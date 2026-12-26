// SPDX-License-Identifier: AGPL-3.0-only
// The Open shortcut: Cmd+O on Apple devices, Ctrl+O everywhere else.
import copy from '../app/copy';

type ShortcutKeys = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/** Apple platforms use Cmd for shortcuts; `navigator.platform` reports MacIntel, iPhone or iPad. */
export const isApple = (platform: string): boolean => /Mac|iPhone|iPad/.test(platform);

/** The hint under the drop zone, for `navigator.platform`. */
export function shortcutLabel(platform: string): string {
  return isApple(platform) ? copy.shortcutMac : copy.shortcutOther;
}

/**
 * True for the platform's Open shortcut, without Shift or Alt (those are other browser commands).
 * Matches the O key by the letter typed, or by its physical position when the layout types no Latin
 * letter there (Cyrillic, Greek and so on). A Latin layout that puts another letter there, like
 * Dvorak's R, keeps that letter's own shortcut.
 */
export function isOpenShortcut(e: ShortcutKeys, platform: string): boolean {
  const typedO = e.key === 'o' || e.key === 'O';
  const physicalO = e.code === 'KeyO' && !/^[a-z]$/i.test(e.key);
  if (!typedO && !physicalO) return false;
  if (e.shiftKey || e.altKey) return false;
  return isApple(platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}
