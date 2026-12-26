// SPDX-License-Identifier: AGPL-3.0-only
// Every user-facing string in Leaflet, kept in one place.

const copy = {
  emptyTitle: 'Open a PDF to start editing',
  emptyBody: 'Your file stays on this device. Leaflet never uploads anything.',
  openButton: 'Open PDF',
  saveButton: 'Save',
  sourceLink: 'Source code',
  toolbarLabel: 'Toolbar',
  passwordTitle: 'This PDF is password protected',
  passwordBody: 'Enter the password to open it. The password never leaves this device.',
  passwordWrong: "That password didn't work. Try again.",
  passwordSubmit: 'Open',
  passwordLabel: 'Password',
  passwordCancel: 'Cancel',
  errorNotPdf: "This file isn't a PDF Leaflet can open.",
  errorEngine: "Leaflet's PDF engine stopped. Open the file again.",
  errorXfa:
    "This PDF uses an Adobe-only form format (XFA) that Leaflet can't edit. Open it in Adobe Acrobat Reader instead.",
  noticeRepaired: 'This PDF was damaged. Leaflet repaired it, but check that everything looks right.',
  noticeSigned: 'This PDF is digitally signed. Saving any change will invalidate the signature.',
  noticeRestricted: "This PDF restricts editing. The copy you save won't have those restrictions.",
  noticeUnlocked: "The copy you save won't need a password.",
  offlineReady: 'Ready to work offline',
  updateAvailable: 'Update available',
  updateReload: 'Reload',
  installHintIos:
    'Add Leaflet to your Home Screen so it keeps working offline: tap Share, then Add to Home Screen.',
  dropHint: 'Drop a PDF to open it',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  zoomFit: 'Fit width',
  viewerLabel: 'Document pages',
  zoomLevel: 'Zoom level',
  opening: 'Opening PDF',
  dismiss: 'Dismiss',
  saveFailed: "Leaflet couldn't save this PDF. Try again.",
} as const;

export default copy;
