// Where settings live: storage.sync, shared between the user's devices, with a
// full copy in storage.local. Sync refuses an item over 8 KB (a long list of
// blocked channels) and too many writes in a row; such a key is then read from
// the local copy, so that nothing the user set is lost.
(function () {
  function load(keys, done) {
    chrome.storage.sync.get(keys, synced => {
      chrome.storage.local.get([...keys, 'syncFailed'], local => {
        const failed = new Set(local.syncFailed || []);
        const data = {};
        keys.forEach(key => {
          const value = failed.has(key) || synced?.[key] === undefined ? local[key] : synced[key];
          if (value !== undefined) data[key] = value;
        });
        done(data);
      });
    });
  }

  function save(data, done) {
    const keys = Object.keys(data);
    const finish = failed => chrome.storage.local.get(['syncFailed'], local => {
      const all = (local.syncFailed || []).filter(key => !keys.includes(key));
      chrome.storage.local.set({ ...data, syncFailed: [...all, ...failed] }, done);
    });
    chrome.storage.sync.set(data, () => {
      if (!chrome.runtime.lastError) return finish([]);
      // One item spoils the whole write: try them one by one.
      const failed = [];
      let left = keys.length;
      keys.forEach(key => chrome.storage.sync.set({ [key]: data[key] }, () => {
        if (chrome.runtime.lastError) failed.push(key);
        if (!--left) finish(failed);
      }));
    });
  }

  globalThis.YTFStore = { load, save };
})();
