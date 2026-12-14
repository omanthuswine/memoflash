(() => {
  const origin = window.location.origin;

  function announceReady() {
    window.postMessage({ type: 'MEMOFLASH_BLOCKER_READY', version: chrome.runtime.getManifest().version }, origin);
  }

  announceReady();

  window.addEventListener('message', e => {
    if (e.source !== window || e.origin !== origin || !e.data || typeof e.data !== 'object') return;
    if (e.data.type === 'MEMOFLASH_BLOCKER_PING') {
      announceReady();
    } else if (e.data.type === 'MEMOFLASH_BLOCK_SYNC') {
      chrome.runtime.sendMessage({ type: 'SYNC_STATE', payload: e.data.payload }).catch(() => {});
    }
  });
})();
