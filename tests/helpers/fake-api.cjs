// In-memory stand-in for the parts of the chrome/browser extension API the panel uses.
// Every behaviour can be overridden per test through the returned object.

/** Storage keeps copies, like the real one: later changes to the object must not show up in it. */
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * options: granted, grantOnRequest (website access), tab (the active tab, null
 * for none), windowId, pageBlocks (texts of the page). The returned api also has
 * calls (what was called), store (what is stored) and listeners (tab events).
 */
function createFakeApi(options = {}) {
  const store = {};
  const calls = [];
  const listeners = { activated: [], updated: [] };

  const api = {
    calls,
    store,
    listeners,
    granted: options.granted ?? true,
    grantOnRequest: options.grantOnRequest ?? true,
    requestThrows: false,
    containsRejects: false,
    tab: options.tab === undefined
      ? { id: 7, url: 'https://example.com/list', title: 'Example list', windowId: 1, active: true }
      : options.tab,
    windowId: options.windowId === undefined ? 1 : options.windowId,
    pageBlocks: options.pageBlocks || [],
    executeScriptImpl: null,

    runtime: {
      getManifest: () => ({ version: '9.9.9' })
    },

    storage: {
      local: {
        get: async (key) => (key in store ? { [key]: clone(store[key]) } : {}),
        set: async (obj) => {
          for (const k of Object.keys(obj)) store[k] = clone(obj[k]);
        },
        remove: async (key) => {
          delete store[key];
        }
      }
    },

    permissions: {
      contains: async () => {
        if (api.containsRejects) throw new Error('contains failed');
        return api.granted;
      },
      request: (perm) => {
        calls.push(['permissions.request', perm]);
        if (api.requestThrows) throw new Error('permissions.request may only be called from a user input handler');
        const granted = api.grantOnRequest;
        if (granted) api.granted = true;
        return Promise.resolve(granted);
      }
    },

    tabs: {
      query: async () => (api.tab ? [api.tab] : []),
      onActivated: { addListener: (fn) => listeners.activated.push(fn) },
      onUpdated: { addListener: (fn) => listeners.updated.push(fn) }
    },

    windows: {
      getCurrent: async () => ({ id: api.windowId })
    },

    scripting: {
      executeScript: async (details) => {
        calls.push(['executeScript', details]);
        if (api.executeScriptImpl) return api.executeScriptImpl(details);
        if (details.files) return [{ frameId: 0, result: null }];
        if (details.func && details.func.name === 'callExtract') {
          return [{
            frameId: 0,
            result: {
              blocks: api.pageBlocks.map((text, i) => ({ i, text })),
              url: api.tab.url,
              title: api.tab.title
            }
          }];
        }
        if (details.func && details.func.name === 'callReveal') return [{ frameId: 0, result: { ok: true } }];
        throw new Error('unexpected executeScript call');
      }
    }
  };
  return api;
}

module.exports = { createFakeApi };
