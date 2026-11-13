// Makes clicking the toolbar icon toggle the sidebar directly. Firefox-only
// file - Chrome uses chrome.sidePanel instead, wired up in
// chrome/background.js. Firefox opens the sidebar_action's default_panel
// automatically on click by default, but toggling explicitly also lets a
// second click close it.
browser.action.onClicked.addListener(function () {
  browser.sidebarAction.toggle();
});
