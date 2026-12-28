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

  // Every entry of the card's menu that sends feedback, in menu order. In the
  // Subscriptions feed that is "Hide". In the other feeds it is "Not interested",
  // followed by "Don't recommend channel". Pages without such entries (search
  // results) give an empty list: nothing is sent there.
  function feedbackCommands(data) {
    const found = [];
    const seen = new Set();
    (function walk(node) {
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      if (node.feedbackEndpoint?.feedbackToken) { found.push(node); return; }
      for (const value of Object.values(node)) walk(value);
    })(data);
    return found;
  }

  // The card's data. YouTube keeps it in `rawProps.data` (a function that returns
  // it) and, in older versions, in `data`. Since December 2026 `data` can be a
  // Symbol, which must not hide the real data behind it: try every place and
  // keep the ones that hold an object.
  function dataOf(el) {
    const places = [() => el.rawProps?.data, () => el.componentProps?.data, () => el.data];
    const found = [];
    for (const place of places) {
      try {
        const value = place();
        const data = typeof value === 'function' ? value() : value;
        if (data && typeof data === 'object') found.push(data);
      } catch (error) { /* try the next place */ }
    }
    return found;
  }

  // wanted: 'first' (hide / not interested) or 'channel' (don't recommend channel)
  function commandOf(card, wanted = 'first') {
    for (const el of [card, card.querySelector('yt-lockup-view-model')]) {
      for (const data of el ? dataOf(el) : []) {
        const commands = feedbackCommands(data);
        const command = wanted === 'channel' ? commands[1] : commands[0];
        if (command) return command;
      }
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

  // content.js sends "ytf-hide-on-youtube" for "Sync Hide with YouTube" too. It
  // marks the card with data-ytf-hide-channel when the channel is to be dropped.
  document.addEventListener('ytf-hide-on-youtube', event => {
    const card = event.target;
    const command = commandOf(card, card.hasAttribute('data-ytf-hide-channel') ? 'channel' : 'first');
    if (!command) return;
    card.setAttribute('data-ytf-hide-sent', ''); // tells watched.js
    queue.push({ card, command });
    sendNext();
  });
})();
