// Runs in the page's own context, where YouTube's router and card data are.
(function () {
  // ── "Sort Subscriptions List" ────────────────────────────
  // subs-sort.js asks for the channel ids of the sidebar entries; YouTube keeps
  // them in the entries' data. Read again every time: YouTube reuses entries.
  document.addEventListener('ytf-channel-ids', () => {
    document.querySelectorAll('ytd-guide-entry-renderer').forEach(entry => {
      const id = entry.data?.navigationEndpoint?.browseEndpoint?.browseId || '';
      if (!id.startsWith('UC')) entry.removeAttribute('data-ytf-channel');
      else if (entry.getAttribute('data-ytf-channel') !== id) entry.setAttribute('data-ytf-channel', id);
    });
  });

  // ── "Also hide on YouTube" ───────────────────────────────
  // watched.js sends "ytf-hide-on-youtube" from a card. The command behind
  // "Hide" in that card's menu is read from YouTube's data and run, so no menu
  // opens and no text or icon has to be recognised: it works in every language.
  const PAUSE_MS = 500;
  const queue = [];
  let sending = false;

  function firstMatch(node, test, seen = new Set()) {
    if (!node || typeof node !== 'object' || seen.has(node)) return null;
    seen.add(node);
    const hit = test(node);
    if (hit) return hit;
    for (const value of Object.values(node)) {
      const found = firstMatch(value, test, seen);
      if (found) return found;
    }
    return null;
  }

  // The first entry of the card's menu that sends feedback: "Hide" in the
  // Subscriptions feed.
  const hideCommand = data => firstMatch(data, node => {
    const entry = node.listItemViewModel || node.menuServiceItemRenderer;
    return entry && firstMatch(entry, part => (part.feedbackEndpoint?.feedbackToken ? part : null));
  });

  function commandOf(card) {
    for (const el of [card, card.querySelector('yt-lockup-view-model')]) {
      const data = el && (el.data || el.rawProps?.data || el.componentProps?.data);
      const command = hideCommand(typeof data === 'function' ? data() : data);
      if (command) return command;
    }
    return null;
  }

  function sendNext() {
    if (sending || !queue.length) return;
    sending = true;
    const { card, command } = queue.shift();
    document.querySelector('ytd-app')?.dispatchEvent(new CustomEvent('yt-action', {
      bubbles: true,
      composed: true,
      detail: { actionName: 'yt-service-request', args: [card, command], returnValue: [] },
    }));
    setTimeout(() => { sending = false; sendNext(); }, PAUSE_MS);
  }

  document.addEventListener('ytf-hide-on-youtube', event => {
    const card = event.target;
    const command = commandOf(card);
    if (!command) return;
    card.setAttribute('data-ytf-hide-sent', ''); // tells watched.js
    queue.push({ card, command });
    sendNext();
  });
})();
