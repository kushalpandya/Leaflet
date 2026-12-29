<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<script lang="ts">
  import copy from './app/copy';
  import { onMount, tick } from 'svelte';
  import { startRouter } from './app/router';
  import { session } from './app/session.svelte';
  import { addImageFile, armMarkup, armTool, deselect, endEditing, forgetMissing, nudge, objectById, redo, removeSelected, resetToOriginal, rotateBy, toggleUnderline, undo } from './edit/actions';
  import { copyButton, installClipboard, keyCopy, pasteButton, preparePicture } from './edit/copypaste';
  import { canCopy } from './edit/clipboard';
  import { editor } from './edit/editor.svelte';
  import ObjectLayer from './edit/ObjectLayer.svelte';
  import ToolOptions from './edit/ToolOptions.svelte';
  import { isTypingTarget, matchShortcut } from './edit/shortcuts';
  import { isItem } from './engine/types';
  import { onDropFile, onLaunchFile, pickFile, PDF_ACCEPT } from './files/open';
  import Landing from './landing/Landing.svelte';
  import { isOpenShortcut } from './landing/shortcut';
  import EditorBar from './ui/EditorBar.svelte';
  import Notice from './ui/Notice.svelte';
  import PasswordDialog from './ui/PasswordDialog.svelte';
  import PwaStatus from './ui/PwaStatus.svelte';
  import ResetWarning from './ui/ResetWarning.svelte';
  import SavePreview from './ui/SavePreview.svelte';
  import SaveWarning from './ui/SaveWarning.svelte';
  import Viewer from './viewer/Viewer.svelte';

  let root = $state<HTMLDivElement | null>(null);
  let viewer = $state<ReturnType<typeof Viewer> | null>(null);
  let zoom = $state(1);
  let dragging = $state(false);
  /** Height of the PWA messages, 0 when there are none. They float on the landing page and sit above the bottom tools with a document. */
  let floatHeight = $state(0);

  const current = $derived(session.state);
  const viewing = $derived(current.kind === 'ready' && session.engine !== null);
  const notices = $derived(session.notices());

  /** The warning before a save that applies redactions is open, with how many added items the boxes cut. */
  let warning = $state<{ cut: number; flatten: boolean } | null>(null);

  // Saving applies every Redact and Whiteout to the saved file for good, so each such save asks first,
  // a flattened copy too. The warning's Save runs the save that asked.
  function save(flatten = false) {
    const { boxes, cut } = session.removals();
    if (boxes > 0) warning = { cut, flatten };
    else void (flatten ? session.saveFlattened() : session.save());
  }

  // Leaving the document (Back, Forward) closes the warning.
  $effect(() => {
    if (!viewing) warning = null;
  });

  async function closeWarning() {
    warning = null;
    await tick();
    document.querySelector<HTMLElement>('.editor-bar .save')?.focus();
  }

  // Download and Cancel in the Save preview return focus to Save. Leaving the document closes it too (the
  // session drops the preview), and then focus is left where it is.
  async function closePreview() {
    await tick();
    document.querySelector<HTMLElement>('.editor-bar .save')?.focus();
  }

  /** The Reset to original dialog is open. */
  let resetting = $state(false);

  // Leaving the document (Back, Forward) closes it.
  $effect(() => {
    if (!viewing) resetting = false;
  });

  async function closeReset() {
    resetting = false;
    await tick();
    document.querySelector<HTMLElement>('.editor-bar .reset')?.focus();
  }

  /** The file picker couldn't open at all (the system picker failed and so did the file input): shown on the landing page, or as a notice over a document. */
  let pickerFailed = $state(false);

  // Any file opening, however it was chosen, ends the message, and so does leaving the document it was shown over.
  let wasReady = false;
  $effect(() => {
    const kind = current.kind;
    if (kind === 'loading' || (wasReady && kind !== 'ready')) pickerFailed = false;
    wasReady = kind === 'ready';
  });

  async function open() {
    pickerFailed = false;
    let picked;
    try {
      // The system picker failing for a reason other than cancelling falls back to a file input inside pickFile.
      picked = await pickFile();
    } catch {
      pickerFailed = true;
      return;
    }
    if (picked) await session.openFile(picked.file, picked.handle);
  }

  // The always-present file input: the fallback picker writes here too, and it is what automation uses.
  function inputChanged(event: Event & { currentTarget: HTMLInputElement }) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (file) {
      pickerFailed = false;
      void session.openFile(file);
    }
  }

  // Cmd+O or Ctrl+O opens Leaflet's picker instead of the browser's own Open dialog.
  function keydown(event: KeyboardEvent) {
    if (isOpenShortcut(event, navigator.platform)) {
      event.preventDefault();
      // The password dialog is modal, so finish or cancel it first; and let an opening file finish.
      if (current.kind !== 'password' && current.kind !== 'loading' && !event.repeat) void open();
      return;
    }
    if (viewing) editingKey(event);
  }

  function editingKey(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    const action = matchShortcut(event, navigator.platform);
    // Another tab edits the document: nothing here changes it (Copy changes nothing, so it still works).
    if (!action || (session.readOnly && action !== 'copy')) return;
    const target = event.target as Element | null;
    const inBox = target instanceof Element && target.closest('[data-text-editor]') !== null;
    const inField = target instanceof Element && target.closest('[data-form-field]') !== null;
    const documentKey = action === 'undo' || action === 'redo';
    if (inField && action === 'escape' && !event.isComposing && event.keyCode !== 229 && !event.shiftKey) {
      // Escape leaves a form field (not while Safari ends a composition: it reports isComposing false with keyCode 229): its typing is sealed by the blur, and focus goes to the viewer, where the keys scroll.
      // (A select with its list open never delivers Escape to the page: the browser closes the list.)
      event.preventDefault();
      (target as HTMLElement).blur();
      document.querySelector<HTMLElement>('[data-doc-id]')?.focus({ preventScroll: true });
      return;
    }
    if (inField) {
      // A form field keeps its own keys (arrows between radio buttons, Space, Delete) but gives up undo and redo to the document.
      if (!documentKey) return;
    } else if (isTypingTarget(target) && !(inBox && (documentKey || action === 'underline'))) {
      // Other fields keep their own keys, undo included; the box being typed in only gives up undo, redo and underline.
      return;
    }
    // Text an input method is still composing belongs to it.
    if (event.isComposing) return;
    switch (action) {
      case 'undo':
      case 'redo':
        event.preventDefault();
        if (action === 'undo') undo();
        else redo();
        return;
      case 'copy':
      case 'cut':
        // Not cancelled: the browser's copy or cut event is how it normally happens. Only where none fires does `keyCopy` do it.
        keyCopy(action === 'cut', target);
        return;
      case 'underline':
        // Only with a box selected: otherwise the browser's own shortcut stands.
        if (toggleUnderline()) event.preventDefault();
        return;
      case 'delete':
        if (editor.selected === null) return;
        event.preventDefault();
        removeSelected();
        return;
      case 'tool-text':
        event.preventDefault();
        editor.setTool(editor.tool === 'text' ? 'select' : 'text');
        return;
      case 'tool-edittext':
        event.preventDefault();
        endEditing();
        editor.setTool(editor.tool === 'edittext' ? 'select' : 'edittext');
        return;
      case 'tool-pen':
      case 'tool-highlighter': {
        // Drawing modes toggle: arming one ends typing and clears the selection.
        event.preventDefault();
        const tool = action === 'tool-pen' ? 'pen' : 'highlighter';
        if (editor.tool === tool) editor.setTool('select');
        else armTool(tool);
        return;
      }
      case 'rotate-right':
      case 'rotate-left': {
        // Only for a picture, ink, shape or drawing.
        const selected = objectById(editor.selected);
        if (!selected || !isItem(selected)) return;
        event.preventDefault();
        rotateBy(action === 'rotate-right' ? 90 : -90);
        return;
      }
      case 'escape':
        if (editor.editing !== null) endEditing();
        else if (editor.selected !== null) deselect();
        else if (editor.tool !== 'select') editor.setTool('select');
        else return;
        event.preventDefault();
        return;
      default: {
        if (editor.selected === null) return;
        event.preventDefault();
        const by = event.shiftKey ? 10 : 1;
        const [dx, dy] = { 'nudge-up': [0, -by], 'nudge-down': [0, by], 'nudge-left': [-by, 0], 'nudge-right': [by, 0] }[action];
        nudge(dx, dy);
      }
    }
  }

  // Cut, Copy and Paste of the selected object: the document's clipboard events, for as long as the app lives.
  $effect(() => installClipboard());

  /** An object that Copy can take is selected and not being typed in (a mark, or nothing, can't be copied). */
  const copyable = $derived(editor.editing === null && canCopy(objectById(editor.selected)));

  // The selected picture's bytes are read ahead, since a copy event must write its data at once.
  $effect(() => {
    const selected = objectById(editor.selected);
    if (selected?.type === 'image') preparePicture(selected.image);
  });

  // An undo, a redo or another tab's edits can take the selected box away.
  $effect(() => {
    void session.edits.objects;
    forgetMissing();
  });

  // Back to the landing page, with focus on the way to open another file. The document stays
  // remembered, and the engine frees it in the background.
  async function leave() {
    session.leave();
    await tick();
    document.querySelector<HTMLElement>('.landing .drop button')?.focus();
  }

  // The address names the document to show: on load, and on Back and Forward.
  onMount(() => startRouter());

  // Edits that can't be stored (a password document, storage off or full) would be lost by leaving:
  // the browser asks first. Only listening while that is so, since the listener alone can keep
  // some browsers from caching the page for Back and Forward.
  $effect(() => {
    if (!session.unsafeToLeave) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (session.takeUnloadPass()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  // A PDF opened with the installed app from the operating system.
  onLaunchFile((picked) => void session.openFile(picked.file, picked.handle));

  $effect(() => {
    if (!root) return;
    return onDropFile(
      root,
      (file) => void session.openFile(file),
      (over) => (dragging = over),
    );
  });
</script>

<svelte:window onkeydown={keydown} />

<div class={['app', { viewing }]} style:--float-space="{viewing ? 0 : floatHeight}px"
  style:--pwa-space="{viewing ? floatHeight : 0}px"
  bind:this={root}>
  {#if current.kind === 'ready' && session.engine}
    <EditorBar
      name={current.name}
      saving={session.saving || session.newerEdits}
      bind:zoom
      onsave={() => save()}
      canReset={session.canReset}
      onreset={() => {
        if (session.canReset) resetting = true;
      }}
      hasFields={session.fields.length > 0}
      onsaveflattened={() => save(true)}
      onfit={() => viewer?.fitWidth()}
      onclose={() => void leave()}
      tool={editor.tool}
      ontool={(tool, keep) => {
        if (session.readOnly) return;
        if (tool === 'pen' || tool === 'highlighter') {
          armTool(tool);
          return;
        }
        if (tool === 'text' || tool === 'comment' || tool === 'edittext') endEditing();
        editor.setTool(tool, keep);
      }}
      canUndo={session.edits.canUndo}
      canRedo={session.edits.canRedo}
      onundo={undo}
      onredo={redo}
      canCopy={copyable}
      canCut={copyable && !session.readOnly}
      canPaste={!session.readOnly}
      oncut={() => copyButton(true)}
      oncopy={() => copyButton(false)}
      onpaste={() => void pasteButton()}
      readOnly={session.readOnly}
      onimage={(file) => void addImageFile(file)}
      onshape={(kind, keep) => {
        if (session.readOnly) return;
        endEditing();
        editor.armShape(kind, keep);
      }}
      onmarkup={(kind) => !session.readOnly && armMarkup(kind)}
      onredact={(kind, keep) => {
        if (session.readOnly) return;
        endEditing();
        editor.armRedact(kind, keep);
      }}
    />
    <!-- The armed Pen's, Highlighter's or Markup tool's colour (and weight); fixed, so it sits outside the page flow. -->
    {#if (editor.tool === 'pen' || editor.tool === 'highlighter' || editor.tool === 'markup') && !session.readOnly}
      <ToolOptions />
    {/if}
    <main class="content">
      {#if notices.length > 0 || session.readOnly || session.engineStalled || pickerFailed}
        <div class="notices">
          {#if session.engineStalled}
            <!-- Not dismissable, and only offered: nothing restarts by itself, since a big file's save may just be slow. -->
            <Notice urgent message={copy.engineStalled} action={{ label: copy.engineRestart, onclick: () => void session.restartEngine() }} />
          {/if}
          {#if session.newerEdits}
            <!-- Not dismissable, and no way to take the document over: its edits are from a newer Leaflet, which this tab can't write. -->
            <Notice message={copy.readOnlyNewerVersion} />
          {:else if session.editsUnreadable}
            <!-- Not dismissable: the stored edits couldn't be read, so nothing is written over them until a read works. -->
            <Notice message={copy.readOnlyEditsUnreadable} action={{ label: copy.tryAgain, onclick: () => void session.retryEdits() }} />
          {:else if session.readOnly}
            <!-- Not dismissable: it says why the tools are disabled, and offers the way out. -->
            <Notice
              message={copy.readOnlyOtherTab}
              action={{ label: copy.editHereInstead, onclick: () => void session.editHere(), busy: session.takingOver }}
            />
          {/if}
          {#if pickerFailed}
            <Notice urgent message={copy.errorPickerFailed} ondismiss={() => (pickerFailed = false)} />
          {/if}
          {#each notices as notice (notice)}
            <!-- A failed save is announced at once: the file wasn't written. -->
            <Notice urgent={notice === session.saveError} message={notice} ondismiss={() => session.dismissNotice(notice)} />
          {/each}
        </div>
      {/if}
      <div class="viewer">
        <Viewer
          bind:this={viewer}
          bind:zoom
          engine={session.engine}
          pages={current.info.pages}
          docId={current.docId}
          initialPage={current.initialPage}
          initialZoom={current.initialZoom}
          onpagechange={(index) => session.pageChanged(index)}
          onzoomchange={(z) => session.zoomChanged(z)}
          onviewcentre={(centre) => (editor.viewCentre = centre)}
        >
          {#snippet overlay(index: number, scale: number)}
            <ObjectLayer {index} page={current.info.pages[index]} {scale} />
          {/snippet}
        </Viewer>
      </div>
    </main>
    <!-- Tells assistive technology a Copy happened: nothing on screen changes. -->
    <div class="visually-hidden" id="clipboard-status" role="status" aria-live="polite"></div>
    {#if dragging}
      <div class="drop-overlay" aria-hidden="true"><span class="drop-label">{copy.dropActive}</span></div>
    {/if}
  {:else}
    <!-- No document: the landing page. A file waiting for its password keeps it behind the dialog. -->
    <Landing
      error={current.kind === 'error' ? current.message : pickerFailed ? copy.errorPickerFailed : undefined}
      {dragging}
      busy={current.kind === 'loading'}
      stalled={current.kind === 'loading' && session.engineStalled}
      onrestart={() => void session.restartEngine()}
      onopen={open}
      onopenrecent={(id, page) => void session.openFromList(id, page)}
    />
  {/if}
  <div class={['pwa-slot', { floating: !viewing }]} bind:clientHeight={floatHeight}><PwaStatus /></div>
  <input class="file-input" type="file" accept={PDF_ACCEPT} hidden onchange={inputChanged} />
  {#if warning}
    <SaveWarning
      cut={warning.cut}
      onconfirm={() => {
        // From the Save button's own click, so the file picker and share sheet still have their gesture.
        void (warning?.flatten ? session.saveFlattened() : session.save());
        void closeWarning();
      }}
      oncancel={() => void closeWarning()}
    />
  {/if}
  {#if session.savePreview}
    <SavePreview
      name={session.savePreview.name}
      bytes={session.savePreview.bytes}
      ondownload={() => {
        // From the Download button's own click, so the file picker and permission prompts still have their gesture.
        void session.downloadPreview();
        void closePreview();
      }}
      oncancel={() => {
        session.cancelPreview();
        void closePreview();
      }}
    />
  {/if}
  {#if resetting}
    <ResetWarning
      onconfirm={() => {
        resetToOriginal();
        void closeReset();
      }}
      oncancel={() => void closeReset()}
    />
  {/if}
  {#if current.kind === 'password'}
    <PasswordDialog
      wrong={current.wrong}
      stalled={session.engineStalled}
      onrestart={() => void session.restartEngine()}
      onsubmit={(password) => session.submitPassword(password)}
      oncancel={() => session.cancelPassword()}
    />
  {/if}
</div>

<style>
  /* An open document fills the window: pages scroll inside the viewer, the bars stay put. */
  .app.viewing {
    --editor-bottom-bar: 3.5rem;
    display: flex;
    flex-direction: column;
    height: 100dvh;
    box-sizing: border-box;
    /* Narrow screens: room for the editor's tool bar, fixed to the bottom of the window. */
    padding-bottom: calc(var(--editor-bottom-bar) + env(safe-area-inset-bottom));
  }

  .content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  /* The landing page scrolls as a whole, so PWA messages float over its bottom edge. */
  .pwa-slot.floating {
    position: fixed;
    left: 0;
    right: 0;
    bottom: env(safe-area-inset-bottom);
    z-index: 5;
    max-width: 32rem;
    margin: 0 auto;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }

  .notices {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem;
    padding-left: calc(0.5rem + env(safe-area-inset-left));
    padding-right: calc(0.5rem + env(safe-area-inset-right));
  }

  .viewer {
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  /* A file dragged over an open document replaces it on drop. */
  .drop-overlay {
    position: fixed;
    inset: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    background: rgb(var(--shadow) / 0.12);
  }

  .drop-overlay::before {
    content: '';
    position: absolute;
    inset: calc(0.75rem + env(safe-area-inset-top)) calc(0.75rem + env(safe-area-inset-right))
      calc(0.75rem + env(safe-area-inset-bottom)) calc(0.75rem + env(safe-area-inset-left));
    border: 3px dashed var(--accent);
    border-radius: 18px;
  }

  .drop-label {
    padding: 0.75rem 1.5rem;
    border-radius: 999px;
    background: var(--accent);
    color: var(--on-accent);
    font-weight: 600;
    font-size: 1.125rem;
    box-shadow: 0 8px 24px rgb(var(--shadow) / 0.2);
  }

  @media (prefers-reduced-motion: no-preference) {
    .drop-overlay {
      animation: fade-in 120ms ease-out;
    }
  }

  @keyframes fade-in {
    from {
      opacity: 0;
    }
  }

  /* Wide screens: one bar across the top and nothing at the bottom. */
  @media (min-width: 768px) {
    .app.viewing {
      padding-bottom: env(safe-area-inset-bottom);
    }
  }
</style>
