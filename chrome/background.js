// Chrome-only service worker. Makes a click on the toolbar icon open the side
// panel, which Chrome does not do by itself. Firefox uses sidebar_action
// instead, see firefox/background.js.
//
// If this fails, the panel can still be opened from Chrome's own side panel
// menu, so it is only logged. The log is under chrome://extensions ->
// FinderWeb -> "service worker".
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch(function (e) {
    console.warn('[FinderWeb] background: The toolbar icon could not be set to open the side panel', e);
  });
