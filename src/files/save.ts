// SPDX-License-Identifier: AGPL-3.0-only
// Getting a saved PDF back to the user: overwriting the original, the share sheet, or a download.

export type SaveEnv = {
  /** The document was opened through a File System Access handle. */
  hasFileHandle: boolean;
  /** That handle can be written and the user allowed it. */
  canWriteHandle: boolean;
  /** `navigator.share` accepts PDF files. */
  canShareFiles: boolean;
  /** iPhone or iPad, including iPadOS reporting itself as a Mac. */
  isTouchApple: boolean;
};

export type PreviewEnv = {
  /** `navigator.pdfViewerEnabled`: the browser has a built-in PDF viewer (undefined in older browsers). */
  pdfViewerEnabled: boolean | undefined;
  /** iPhone or iPad, including iPadOS reporting itself as a Mac. */
  isTouchApple: boolean;
  /** An automated browser (`navigator.webdriver`). */
  webdriver: boolean;
  /** Test only, `window.__leafletSavePreview`: true or false decides outright, 'detect' skips only the automation check. */
  forced: boolean | 'detect' | undefined;
};

declare global {
  interface Window {
    /** Test only: true or false forces the Save preview on or off; 'detect' decides as a real browser would, automation aside. */
    __leafletSavePreview?: boolean | 'detect';
  }
}

export type SaveStrategy = 'overwrite' | 'share' | 'download';

const UNLOCKED_SUFFIX = ' (unlocked)';
const COPY_SUFFIX = ' (copy)';
const FLATTENED_SUFFIX = ' (flattened)';

/** How long a download's object URL is kept; some browsers start reading it after the click returns. */
const REVOKE_DELAY_MS = 10_000;

export function chooseSaveStrategy(env: SaveEnv): SaveStrategy {
  if (env.hasFileHandle && env.canWriteHandle) return 'overwrite';
  // iOS has no downloads folder worth the name; the share sheet offers Save to Files.
  if (env.isTouchApple && env.canShareFiles) return 'share';
  return 'download';
}

/**
 * Whether a save shows the finished PDF in the browser's own viewer first. Desktop browsers with a
 * viewer do; phones and tablets (share sheet) and browsers without one don't. Automated browsers
 * don't unless a test asks, since many tests click Save and expect the file at once.
 */
export function shouldPreview(env: PreviewEnv): boolean {
  if (typeof env.forced === 'boolean') return env.forced;
  if (env.webdriver && env.forced !== 'detect') return false;
  return env.pdfViewerEnabled === true && !env.isTouchApple;
}

/** The environment `shouldPreview` decides from, read from the browser. */
export function previewEnv(): PreviewEnv {
  return {
    pdfViewerEnabled: navigator.pdfViewerEnabled,
    // A phone or tablet that says so in its user agent never previews, even where it reports no touch points
    // (an emulated device): its save is the share sheet.
    isTouchApple: isTouchApple() || /iPhone|iPad/.test(navigator.userAgent),
    webdriver: navigator.webdriver === true,
    // Test only. Not gated behind `__leafletTestHooks` (as `__leafletForceInputPicker` isn't): specs that rely on real
    // download events set this flag alone, and a page can only change its own saving, never anyone else's.
    forced: window.__leafletSavePreview,
  };
}

/** The name for a copy without the original's password or restrictions: `report.pdf` becomes `report (unlocked).pdf`. */
export function unlockedName(name: string): string {
  return withSuffix(name, UNLOCKED_SUFFIX);
}

/** The name for a copy saved beside a signed or repaired original: `report.pdf` becomes `report (copy).pdf`. */
export function copyName(name: string): string {
  return withSuffix(name, COPY_SUFFIX);
}

/** The name for a copy of a form with its answers locked in: `report.pdf` becomes `report (flattened).pdf`. */
export function flattenedName(name: string): string {
  return withSuffix(name, FLATTENED_SUFFIX);
}

function withSuffix(name: string, suffix: string): string {
  const stem = name.replace(/\.pdf$/i, '');
  return stem.endsWith(suffix) ? `${stem}.pdf` : `${stem}${suffix}.pdf`;
}

/** Writes `bytes` using `strategy`. Resolves 'cancelled' when the user dismisses the share sheet. */
export async function saveFile(
  bytes: Uint8Array,
  name: string,
  strategy: SaveStrategy,
  handle?: FileSystemFileHandle,
): Promise<'saved' | 'cancelled'> {
  if (strategy === 'overwrite') {
    if (!handle) throw new Error('Overwriting needs a file handle');
    await overwrite(handle, bytes);
    return 'saved';
  }
  if (strategy === 'share') {
    try {
      await navigator.share({ files: [pdfFile(bytes, name)] });
      return 'saved';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      // The browser refused the share (for example the click's activation ran out): download instead.
      if (!(err instanceof DOMException && err.name === 'NotAllowedError')) throw err;
    }
  }
  download(bytes, name);
  return 'saved';
}

/** True when `handle` supports writing and the user grants read-write access. Asks if needed. */
export async function canWriteHandle(handle: FileSystemFileHandle): Promise<boolean> {
  if (typeof handle.createWritable !== 'function') return false;
  const h = handle as FileSystemFileHandle & PermissionMethods;
  try {
    const options = { mode: 'readwrite' } as const;
    if (typeof h.queryPermission === 'function' && (await h.queryPermission(options)) === 'granted') return true;
    if (typeof h.requestPermission !== 'function') return false;
    return (await h.requestPermission(options)) === 'granted';
  } catch {
    return false;
  }
}

/** True when the share sheet accepts PDF files. */
export function canShareFiles(): boolean {
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    return navigator.canShare({ files: [pdfFile(new Uint8Array(0), 'document.pdf')] });
  } catch {
    return false;
  }
}

export function isTouchApple(): boolean {
  return navigator.maxTouchPoints > 1 && /Mac|iPhone|iPad/.test(navigator.userAgent);
}

/** Permission methods from the File System Access spec, missing from TypeScript's DOM types. */
type PermissionMethods = {
  queryPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (options: { mode: 'readwrite' }) => Promise<PermissionState>;
};

function pdfFile(bytes: Uint8Array, name: string): File {
  return new File([bytes as Uint8Array<ArrayBuffer>], name, { type: 'application/pdf' });
}

async function overwrite(handle: FileSystemFileHandle, bytes: Uint8Array): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes as Uint8Array<ArrayBuffer>);
    await writable.close();
  } catch (err) {
    // Leave the original untouched rather than half written.
    await writable.abort().catch(() => {});
    throw err;
  }
}

function download(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(pdfFile(bytes, name));
  const a = Object.assign(document.createElement('a'), { href: url, download: name, hidden: true });
  document.body.append(a);
  try {
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
}
