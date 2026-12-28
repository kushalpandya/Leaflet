# Leaflet

Leaflet is a free PDF editor that runs entirely in your web browser. Open a PDF, view its pages, and save a copy, all without creating an account or installing anything.

## Your files stay on your device

Leaflet never uploads your files. Everything happens on your own computer, phone, or tablet. Once the page has loaded, Leaflet keeps working even without an internet connection.

## Using Leaflet

1. Open Leaflet in your browser.
2. Select **Open PDF** and choose a file.
3. When you're done, select **Save**.

You can also drag a PDF onto the page, or press Cmd+O (Ctrl+O on Windows and Linux) to choose one.

To add text, select **Text**, then click or tap where it should go and start typing. Use the row of controls under the toolbar (above the bottom toolbar on a phone) to change the font, size, style, alignment and colour. If the page is a form with lines to write on, a box you place or drag close to a line settles onto it so your text sits on the line; hold Alt (Option on a Mac) while you click or let go to put it exactly where you want it, and nudging with the arrow keys never moves it onto a line. Drag a box to move it, double-click it to change its text, and use **Undo** and **Redo** (Cmd+Z and Shift+Cmd+Z, or Ctrl+Z and Ctrl+Y) to step back and forward. Your text is added to the pages when you save, and stays editable in Leaflet afterwards: PDFs saved by Leaflet open with their text boxes still editable, in any browser.

To change text that is already on the page, select **Edit text** (or press E), then click or tap the line you want to change and start typing. Leaflet covers the old words and writes yours in the same place, size and colour. When the PDF's own font has the letters you type, your text uses that font, so it looks like the rest of the page; if you type a character the PDF's font doesn't have, Leaflet uses a similar font for that line and tells you. A line keeps the edge it was lined up by, so a right-aligned amount stays right-aligned as it gets longer or shorter, and the digits of a column of numbers stay lined up on the decimal point. Text never wraps or shrinks: if a line grows into other text, it gets a red dashed outline and Leaflet warns you. Use the bar that appears to change its size or colour, or select **Restore original text** to put the page's own words back. To delete a line of text, delete all of its letters. Saving removes the old words from the file for good, not just from view. Some PDFs make this harder: a signed PDF stops being validly signed once you change it, and Leaflet tells you so when you open it.

To sign a document, select **Image**, then **Draw signature** and sign with your finger, mouse, trackpad or Apple Pencil. A pen that senses pressure draws a thicker line when you press harder. Select **Done** to place the signature on the page. Or choose **Signature from photo** and take or pick a photo of your signature on white paper: Leaflet removes the paper, shows you the result, and places it when you choose **Use signature**. Drag a signature to move it, drag a corner to resize it, drag the round handle above it to turn it, and use the row of controls to rotate it a quarter turn, change a drawn signature's ink between brown, black and blue, or delete it. **Image from file** adds a photo or picture (JPEG, PNG or WebP) the same way. Photos are placed without their location or camera details.

The last three signatures you place are remembered in this browser on this device, and show first in the **Image** menu so you can sign the next document in one tap. Select the cross beside one to remove it. They stay after you clear your recent documents, and no part of a document is kept with them.

To mark up a page, select **Shapes** and choose a line, arrow, rectangle, ellipse or triangle. Drag on the page with a mouse or Apple Pencil to draw it (hold Shift for a square, a circle or a straight line), or click or tap to place one at a standard size. Drag a shape to move it, a corner to resize it, or the round handle above it to turn it; for a line or arrow, drag either end.

To draw freehand, select **Pen** or **Highlighter**, choose a colour and thickness in the bar that appears, then drag on the page with a mouse or Apple Pencil. A finger still scrolls the page. The highlighter lets the text show through, and strokes you make one after another with the same pen join into one drawing that moves and resizes as a whole. Press P for the pen or H for the highlighter, and Escape when you're done.

To mark text, select **Markup** and choose **Highlight**, **Underline** or **Strike out**, then drag across the words with a mouse or Apple Pencil, or click or tap a word to mark just that one. Choose a colour in the bar that appears. Select a mark to change its colour or delete it.

To leave a note, select **Comment** and click or tap the page where it should point, then type. The bubble appears above and to the right of that spot (below or to the left when there's no room). Drag the round handle on the tip to aim the tail somewhere else, drag the bubble to move it without moving the tip, and drag its sides to make it wider or narrower. Choose a font, size and text colour, and a bubble colour, in the bar that appears.

To fill in a form, click or tap a field on the page and type, tick a box, or pick from a list. Fields are highlighted so you can see where they are, and **Undo** and **Redo** step through your answers like any other change. When you save, your answers are written into the PDF's own fields, so it stays fillable and other apps show them. To send a copy with the answers locked in, open **Save options** beside **Save** and choose **Save and flatten form**: you get a separate file named like `report (flattened).pdf`, and the form you have open stays fillable. Saving a flattened copy asks first if you have redaction boxes, as any save does.

To remove something from a page, select **Redact** and choose **Redact** or **Whiteout**, then drag a box over it with a mouse or Apple Pencil, or click or tap to place a box at a standard size. Drag a box to move it and a corner to resize it. A Redact blacks out what is under it (choose another colour in the bar that appears); a Whiteout is white, so you can type over it with **Text**. When you save, whatever is under a box is removed from the file for good: the text, the pictures and the drawings, and any form fields and comments that touch it. A drawing or line that only crosses a box is removed whole. Leaflet asks before every save that has boxes, and tells you how many things you added are under them, because those become part of the page and can't be edited again. Text you type over a box afterwards stays editable. Saving can't be undone in the saved file, so check what each box covers first. A pattern or transparency effect that still shows elsewhere on the page can keep the part that was under a box inside the file, even though it doesn't show there. Leaflet keeps your original file in this browser's recent documents until you remove it from the list.

Changes you haven't saved yet are kept in this browser, so they're still there after a reload or when you come back later. PDFs with a password are the exception: their changes are kept only until you close the tab, and Leaflet warns you before you leave. Once you save an unlocked copy, changes to it are kept like any other. If you open the same document in a second tab, it opens read-only there; select **Edit here instead** to move editing to that tab. If the browser can't read your kept changes, the document opens read-only so they're never overwritten; select **Try again** once storage is working.

If Leaflet ever stops responding while it opens or saves a document, it says so and offers **Restart engine**. Restarting opens the document again on the same page and keeps your unsaved changes.

What happens when you save depends on your device:

- In Chrome or Edge on a computer, Leaflet saves back to the file you opened. The first time, your browser asks whether Leaflet may change the file.
- On iPhone and iPad, the share sheet opens, so you can choose Save to Files or send the PDF somewhere else.
- Everywhere else, your browser downloads the PDF.

Leaflet remembers the last five PDFs you opened, in this browser on this device only. If you reload the page or come back to a tab, your document is still there at the page you were reading, and the start page lists your recent documents under **Continue where you left off**. When you save, the remembered copy is updated to what you saved, and opening the saved file again picks up where you left off. A very large PDF may be too big to remember; it still opens, and Leaflet tells you. A PDF with a password asks for it again after you reload or open a new tab, and the password itself is never kept.

Select the cross on a document to remove it, or **Clear all** to remove them all. On a shared computer, anyone using the same browser sees the names and first pages of your recent documents on the start page, so select **Clear all** when you're finished.

Some files are never changed in place. If the PDF had a password, restricted editing, was digitally signed, or was damaged and had to be repaired, Leaflet always saves a new copy and leaves your original as it was.

Leaflet works in recent versions of Chrome, Edge, Firefox, and Safari, and on iPhone and iPad with iOS 17 or later.

## Hosting your own copy

1. Build Leaflet once: install Node.js, then run `npm install` and `npm run build` in the project folder.
2. Upload the `dist` folder to any static web host. Leaflet works at the root of a domain or in a sub-folder.

If you change Leaflet, set `LEAFLET_SOURCE_URL` to where your changed code is published.

So links to your copy show a preview image in chat apps and social sites, set the `LEAFLET_SITE_URL` environment variable to your copy's address (for example `https://pdf.example.com`) when you build.

The recommended security headers are in `public/_headers`. Cloudflare Pages and Netlify read that file as is. On other hosts, copy the same headers into the host's configuration. Without them Leaflet still works, with slightly weaker protection.

## Using Leaflet offline

The first time you open Leaflet, it saves itself on your device and shows "Ready to work offline". After that it opens without an internet connection. On iPhone and iPad, add Leaflet to your Home Screen (tap Share, then Add to Home Screen) so it keeps working offline. When a new version is ready, Leaflet shows "Update available"; select Reload to switch to it.

## Licence

Leaflet is open source under the GNU Affero General Public License, version 3. See [LICENSE](LICENSE) for the full text.

### Fonts

Leaflet comes with these fonts, all under the SIL Open Font License 1.1: Arimo, Tinos and Cousine (Steve Matteson and Google), Inter (Rasmus Andersson), Roboto and Roboto Mono (Christian Robertson and Google), Open Sans (Steve Matteson), Lora (Cyreal), Merriweather (Sorkin Type), Playfair Display (Claus Eggers Sørensen) and Caveat (Impallari Type). Their licences are in [public/fonts/LICENSES](public/fonts/LICENSES). Lora, Merriweather and Playfair Display are included unchanged; the others are trimmed to the characters Leaflet uses.
