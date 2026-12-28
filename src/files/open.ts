// SPDX-License-Identifier: AGPL-3.0-only
// Getting a PDF from the user: the file picker, a file input, or drag and drop.

export type PickedFile = { file: File; handle?: FileSystemFileHandle };

export const PDF_ACCEPT = 'application/pdf,.pdf';

declare global {
  interface Window {
    /** Test only: makes pickFile use the file input, which Playwright can see, instead of showOpenFilePicker. */
    __leafletForceInputPicker?: boolean;
  }
}

/** True when the file says it is a PDF, by type or by name. The engine still checks the bytes. */
export function isPdfFile(file: Pick<File, 'name' | 'type'>): boolean {
  return file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
}

type OpenFilePicker = (options: {
  types?: { description?: string; accept: Record<string, string[]> }[];
  excludeAcceptAllOption?: boolean;
  multiple?: boolean;
}) => Promise<FileSystemFileHandle[]>;

function openFilePicker(): OpenFilePicker | undefined {
  if (window.__leafletForceInputPicker === true) return undefined;
  const picker = (window as unknown as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  return typeof picker === 'function' ? picker.bind(window) : undefined;
}

/**
 * Asks the user for a PDF. Uses the File System Access picker when the browser has one, so the
 * file can later be saved in place. Otherwise, or when that picker fails for any reason but the
 * user cancelling (blocked here, not allowed, the chosen file gone), uses a temporary hidden file
 * input. Resolves null when the user cancels. Rejects when no picker could open: after a failed
 * system picker the page may have no user activation left for the input (the system picker used it
 * up), and the caller says so and asks for another try.
 */
export async function pickFile(): Promise<PickedFile | null> {
  const picker = openFilePicker();
  if (picker) {
    try {
      const [handle] = await picker({ types: [{ accept: { 'application/pdf': ['.pdf'] } }] });
      return handle ? { file: await handle.getFile(), handle } : null;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return null;
      // Anything else: the file input is the way left.
      if (!activationLeft()) throw err;
    }
  }
  return pickWithInput();
}

/** False only when the browser says the page has no user activation, so a file input would silently do nothing. */
function activationLeft(): boolean {
  const activation = (typeof navigator === 'undefined' ? undefined : navigator)?.userActivation;
  return activation === undefined || activation.isActive;
}

function pickWithInput(): Promise<PickedFile | null> {
  const el = Object.assign(document.createElement('input'), { type: 'file', accept: PDF_ACCEPT, hidden: true });
  return new Promise((resolve, reject) => {
    const done = () => {
      el.removeEventListener('change', done);
      el.removeEventListener('cancel', done);
      const file = el.files?.[0];
      el.remove();
      resolve(file ? { file } : null);
    };
    el.addEventListener('change', done);
    el.addEventListener('cancel', done);
    document.body.append(el);
    try {
      el.click();
    } catch (err) {
      el.removeEventListener('change', done);
      el.removeEventListener('cancel', done);
      el.remove();
      reject(err);
    }
  });
}

/**
 * Calls `cb` with the first PDF dropped on `el` (or the first file, if none is a PDF, so the user
 * hears why it didn't open), and `onHover` as a drag enters or leaves it.
 * Returns a function that removes the listeners.
 */
export function onDropFile(el: HTMLElement, cb: (f: File) => void, onHover?: (over: boolean) => void): () => void {
  // dragenter and dragleave fire for every child crossed, so count them.
  let depth = 0;
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;

  const enter = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (depth++ === 0) onHover?.(true);
  };
  const over = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };
  const leave = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) onHover?.(false);
  };
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    onHover?.(false);
    const files = [...(e.dataTransfer?.files ?? [])];
    const file = files.find(isPdfFile) ?? files[0];
    if (file) cb(file);
  };

  el.addEventListener('dragenter', enter);
  el.addEventListener('dragover', over);
  el.addEventListener('dragleave', leave);
  el.addEventListener('drop', drop);
  return () => {
    el.removeEventListener('dragenter', enter);
    el.removeEventListener('dragover', over);
    el.removeEventListener('dragleave', leave);
    el.removeEventListener('drop', drop);
  };
}

type LaunchParams = { files?: readonly FileSystemHandle[] };
type LaunchQueue = { setConsumer(consumer: (params: LaunchParams) => void): void };

/**
 * Calls `cb` with the first PDF the operating system hands to the installed app (Chromium's
 * file handling, declared in the manifest's `file_handlers`). Does nothing in other browsers.
 */
export function onLaunchFile(cb: (picked: PickedFile) => void): void {
  const queue = (window as unknown as { launchQueue?: LaunchQueue }).launchQueue;
  if (!queue) return;
  queue.setConsumer(async (params) => {
    const handle = params.files?.find((h): h is FileSystemFileHandle => h.kind === 'file');
    if (!handle) return;
    try {
      cb({ file: await handle.getFile(), handle });
    } catch {
      // The file went away between launch and reading it; there is nothing to open.
    }
  });
}
