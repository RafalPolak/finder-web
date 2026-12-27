// Firefox-only background script. Makes a click on the toolbar icon open the
// sidebar, and a second click close it. Chrome uses its side panel instead,
// see chrome/background.js.
//
// Firefox only allows toggle() while it is handling the click, so it must be
// called directly in the listener, before anything asynchronous. A failure is
// logged; the log is under about:debugging -> This Firefox -> FinderWeb ->
// Inspect.
browser.action.onClicked.addListener(function () {
  Promise.resolve(browser.sidebarAction.toggle()).catch(function (e) {
    console.warn('[FinderWeb] background: The sidebar could not be toggled', e);
  });
});
