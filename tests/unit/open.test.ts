// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, test, vi } from 'vitest';
import { isPdfFile, pickFile } from '../../src/files/open';

test('isPdfFile trusts the type or the .pdf name', () => {
  expect(isPdfFile({ name: 'report.pdf', type: '' })).toBe(true);
  expect(isPdfFile({ name: 'REPORT.PDF', type: '' })).toBe(true);
  expect(isPdfFile({ name: 'download', type: 'application/pdf' })).toBe(true);
  expect(isPdfFile({ name: 'photo.png', type: 'image/png' })).toBe(false);
  expect(isPdfFile({ name: 'notes.pdf.txt', type: 'text/plain' })).toBe(false);
});

describe('pickFile', () => {
  type FakeInput = {
    type: string;
    accept: string;
    hidden: boolean;
    files: File[] | null;
    clicked: boolean;
    removed: boolean;
    listeners: Map<string, () => void>;
    addEventListener(type: string, fn: () => void): void;
    removeEventListener(type: string, fn: () => void): void;
    click(): void;
    remove(): void;
  };

  let inputs: FakeInput[];
  let clickThrows: boolean;

  function fakeInput(): FakeInput {
    const input: FakeInput = {
      type: '',
      accept: '',
      hidden: false,
      files: null,
      clicked: false,
      removed: false,
      listeners: new Map(),
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      },
      removeEventListener(type) {
        this.listeners.delete(type);
      },
      click() {
        if (clickThrows) throw new Error('blocked');
        this.clicked = true;
      },
      remove() {
        this.removed = true;
      },
    };
    inputs.push(input);
    return input;
  }

  function setup(options: { picker?: () => Promise<unknown>; activation?: { isActive: boolean } }) {
    inputs = [];
    clickThrows = false;
    vi.stubGlobal('window', { showOpenFilePicker: options.picker });
    vi.stubGlobal('document', { createElement: fakeInput, body: { append() {} } });
    vi.stubGlobal('navigator', { userActivation: options.activation });
  }

  afterEach(() => vi.unstubAllGlobals());

  test('resolves a picked handle with its file', async () => {
    const file = new File(['x'], 'a.pdf');
    const handle = { getFile: async () => file };
    setup({ picker: async () => [handle] });
    expect(await pickFile()).toEqual({ file, handle });
    expect(inputs).toHaveLength(0);
  });

  test('a cancelled picker resolves null and opens no input', async () => {
    setup({ picker: async () => Promise.reject(new DOMException('cancelled', 'AbortError')) });
    expect(await pickFile()).toBeNull();
    expect(inputs).toHaveLength(0);
  });

  test('a picker that fails otherwise falls back to the file input', async () => {
    setup({ picker: async () => Promise.reject(new DOMException('blocked', 'SecurityError')), activation: { isActive: true } });
    const picking = pickFile();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    expect(inputs[0].clicked).toBe(true);
    const file = new File(['x'], 'b.pdf');
    inputs[0].files = [file];
    inputs[0].listeners.get('change')?.();
    expect(await picking).toEqual({ file });
    expect(inputs[0].removed).toBe(true);
  });

  test('a file the picker chose but that can no longer be read falls back too', async () => {
    const handle = { getFile: async () => Promise.reject(new DOMException('gone', 'NotFoundError')) };
    setup({ picker: async () => [handle] });
    const picking = pickFile();
    await vi.waitFor(() => expect(inputs).toHaveLength(1));
    inputs[0].listeners.get('cancel')?.();
    expect(await picking).toBeNull();
  });

  test('rejects when the picker failed and the page has no user activation left', async () => {
    setup({ picker: async () => Promise.reject(new DOMException('blocked', 'SecurityError')), activation: { isActive: false } });
    await expect(pickFile()).rejects.toMatchObject({ name: 'SecurityError' });
    expect(inputs).toHaveLength(0);
  });

  test('rejects when the file input cannot be opened', async () => {
    setup({});
    clickThrows = true;
    await expect(pickFile()).rejects.toThrow('blocked');
    expect(inputs[0].removed).toBe(true);
  });
});
