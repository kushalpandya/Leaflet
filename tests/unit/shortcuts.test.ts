// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { isTypingTarget, matchShortcut } from '../../src/edit/shortcuts';

type Keys = Parameters<typeof matchShortcut>[0];

const key = (key: string, mods: Partial<Keys> = {}, code = ''): Keys => ({
  key,
  code,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

const MAC = 'MacIntel';
const WIN = 'Win32';

test('undo and redo on Apple platforms use Cmd', () => {
  expect(matchShortcut(key('z', { metaKey: true }), MAC)).toBe('undo');
  expect(matchShortcut(key('z', { metaKey: true, shiftKey: true }), MAC)).toBe('redo');
  // Shift turns the letter upper case on some browsers.
  expect(matchShortcut(key('Z', { metaKey: true, shiftKey: true }), MAC)).toBe('redo');
  expect(matchShortcut(key('z', { metaKey: true }), 'iPhone')).toBe('undo');
  expect(matchShortcut(key('z', { metaKey: true }), 'iPad')).toBe('undo');
  // Ctrl is not the Apple modifier, and Cmd+Y is not redo there.
  expect(matchShortcut(key('z', { ctrlKey: true }), MAC)).toBeNull();
  expect(matchShortcut(key('y', { metaKey: true }), MAC)).toBeNull();
});

test('undo and redo elsewhere use Ctrl, with Ctrl+Y for redo too', () => {
  expect(matchShortcut(key('z', { ctrlKey: true }), WIN)).toBe('undo');
  expect(matchShortcut(key('z', { ctrlKey: true, shiftKey: true }), WIN)).toBe('redo');
  expect(matchShortcut(key('y', { ctrlKey: true }), WIN)).toBe('redo');
  expect(matchShortcut(key('z', { ctrlKey: true }), 'Linux x86_64')).toBe('undo');
  expect(matchShortcut(key('z', { metaKey: true }), WIN)).toBeNull();
  // Alt makes it another command.
  expect(matchShortcut(key('z', { ctrlKey: true, altKey: true }), WIN)).toBeNull();
});

test('undo follows the key position on layouts without Latin letters', () => {
  expect(matchShortcut(key('я', { ctrlKey: true }, 'KeyZ'), WIN)).toBe('undo');
  // A Latin layout with another letter there keeps that letter's meaning.
  expect(matchShortcut(key('y', { ctrlKey: true }, 'KeyZ'), WIN)).toBe('redo');
});

test('delete, nudges, the Text tool and Escape', () => {
  for (const platform of [MAC, WIN]) {
    expect(matchShortcut(key('Delete'), platform)).toBe('delete');
    expect(matchShortcut(key('Backspace'), platform)).toBe('delete');
    expect(matchShortcut(key('ArrowUp'), platform)).toBe('nudge-up');
    expect(matchShortcut(key('ArrowDown', { shiftKey: true }), platform)).toBe('nudge-down');
    expect(matchShortcut(key('ArrowLeft'), platform)).toBe('nudge-left');
    expect(matchShortcut(key('ArrowRight', { shiftKey: true }), platform)).toBe('nudge-right');
    expect(matchShortcut(key('t'), platform)).toBe('tool-text');
    expect(matchShortcut(key('T', { shiftKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('е', {}, 'KeyT'), platform)).toBe('tool-text');
    expect(matchShortcut(key('Escape'), platform)).toBe('escape');
    // With a modifier they are the browser's or the system's.
    expect(matchShortcut(key('t', { metaKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('t', { ctrlKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('ArrowUp', { altKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('Backspace', { metaKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('a'), platform)).toBeNull();
  }
});

test('typing targets are fields and editable text', () => {
  const el = (tag: string, extra: Partial<{ isContentEditable: boolean; type: string }> = {}) =>
    ({ tagName: tag.toUpperCase(), isContentEditable: false, ...extra }) as unknown as EventTarget;
  expect(isTypingTarget(el('input', { type: 'number' }))).toBe(true);
  expect(isTypingTarget(el('textarea'))).toBe(true);
  expect(isTypingTarget(el('select'))).toBe(true);
  expect(isTypingTarget(el('div', { isContentEditable: true }))).toBe(true);
  expect(isTypingTarget(el('button'))).toBe(false);
  expect(isTypingTarget(el('input', { type: 'color' }))).toBe(false);
  expect(isTypingTarget(el('input', { type: 'checkbox' }))).toBe(false);
  expect(isTypingTarget(null)).toBe(false);
});

test('Cmd+U on Apple and Ctrl+U elsewhere is underline', () => {
  expect(matchShortcut(key('u', { metaKey: true }), MAC)).toBe('underline');
  expect(matchShortcut(key('u', { ctrlKey: true }), WIN)).toBe('underline');
  expect(matchShortcut(key('г', { ctrlKey: true }, 'KeyU'), WIN)).toBe('underline');
  expect(matchShortcut(key('u', { ctrlKey: true }), MAC)).toBeNull();
  expect(matchShortcut(key('u', { metaKey: true, shiftKey: true }), MAC)).toBeNull();
  expect(matchShortcut(key('u', { ctrlKey: true, altKey: true }), WIN)).toBeNull();
  expect(matchShortcut(key('u'), WIN)).toBeNull();
});

test('R rotates right and Shift+R rotates left, with no modifier', () => {
  for (const platform of [MAC, WIN]) {
    expect(matchShortcut(key('r'), platform)).toBe('rotate-right');
    expect(matchShortcut(key('R', { shiftKey: true }), platform)).toBe('rotate-left');
    expect(matchShortcut(key('к', {}, 'KeyR'), platform)).toBe('rotate-right');
    expect(matchShortcut(key('r', { metaKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('r', { ctrlKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('r', { altKey: true }), platform)).toBeNull();
  }
});

test('the shape tool adds no key of its own: R still means rotate and Escape is unchanged', () => {
  for (const platform of [MAC, WIN]) {
    expect(matchShortcut(key('r'), platform)).toBe('rotate-right');
    expect(matchShortcut(key('R', { shiftKey: true }), platform)).toBe('rotate-left');
    expect(matchShortcut(key('Escape'), platform)).toBe('escape');
    expect(matchShortcut(key('Escape', { shiftKey: true }), platform)).toBe('escape');
  }
});

test('E arms Edit text, with no modifier', () => {
  for (const platform of [MAC, WIN]) {
    expect(matchShortcut(key('e'), platform)).toBe('tool-edittext');
    expect(matchShortcut(key('E'), platform)).toBe('tool-edittext');
    expect(matchShortcut(key('у', {}, 'KeyE'), platform)).toBe('tool-edittext');
    expect(matchShortcut(key('E', { shiftKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('e', { metaKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('e', { ctrlKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('e', { altKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('t'), platform)).toBe('tool-text');
  }
});

test('P arms the Pen and H the Highlighter, with no modifier', () => {
  for (const platform of [MAC, WIN]) {
    expect(matchShortcut(key('p'), platform)).toBe('tool-pen');
    expect(matchShortcut(key('h'), platform)).toBe('tool-highlighter');
    expect(matchShortcut(key('з', {}, 'KeyP'), platform)).toBe('tool-pen');
    expect(matchShortcut(key('р', {}, 'KeyH'), platform)).toBe('tool-highlighter');
    expect(matchShortcut(key('P', { shiftKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('H', { shiftKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('p', { metaKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('p', { ctrlKey: true }), platform)).toBeNull();
    expect(matchShortcut(key('h', { altKey: true }), platform)).toBeNull();
    // The existing mappings are unchanged.
    expect(matchShortcut(key('t'), platform)).toBe('tool-text');
    expect(matchShortcut(key('r'), platform)).toBe('rotate-right');
  }
});

test('copy and cut are the platform modifier with C and X, no Shift, no Alt', () => {
  expect(matchShortcut(key('c', { metaKey: true }), MAC)).toBe('copy');
  expect(matchShortcut(key('x', { metaKey: true }), MAC)).toBe('cut');
  expect(matchShortcut(key('C', { metaKey: true }), MAC)).toBe('copy');
  expect(matchShortcut(key('c', { ctrlKey: true }), WIN)).toBe('copy');
  expect(matchShortcut(key('x', { ctrlKey: true }), 'Linux x86_64')).toBe('cut');
  // The other platform's modifier, Shift (Ctrl+Shift+C is the developer tools) and Alt are other commands.
  expect(matchShortcut(key('c', { ctrlKey: true }), MAC)).toBeNull();
  expect(matchShortcut(key('c', { metaKey: true }), WIN)).toBeNull();
  expect(matchShortcut(key('c', { ctrlKey: true, shiftKey: true }), WIN)).toBeNull();
  expect(matchShortcut(key('x', { metaKey: true, shiftKey: true }), MAC)).toBeNull();
  expect(matchShortcut(key('c', { metaKey: true, altKey: true }), MAC)).toBeNull();
  // Paste has no shortcut here: the browser's paste event is the only path.
  expect(matchShortcut(key('v', { metaKey: true }), MAC)).toBeNull();
  expect(matchShortcut(key('v', { ctrlKey: true }), WIN)).toBeNull();
  // Plain C and X are nothing.
  expect(matchShortcut(key('c'), MAC)).toBeNull();
  expect(matchShortcut(key('x'), WIN)).toBeNull();
  // A layout with no Latin letter there uses the key's position.
  expect(matchShortcut(key('с', { metaKey: true }, 'KeyC'), MAC)).toBe('copy');
});
