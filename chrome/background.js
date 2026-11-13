// Makes clicking the toolbar icon open the side panel directly, instead of
// requiring a separate "open side panel" step. Chrome-only file - Firefox
// uses sidebar_action instead, wired up in firefox/background.js.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(function () {
    // Older Chrome versions without sidePanel support simply won't have this
    // API; nothing to fall back to here beyond the manifest side_panel entry.
  });
