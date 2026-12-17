// "Sort Subscriptions List": the subscribed channels in the sidebar in YouTube's
// order, A-Z or newest upload first. YouTube's elements stay where they are
// (moving them would confuse its renderer): the list becomes a flex column and
// every entry gets an `order`. Upload dates come from each channel's public feed
// on youtube.com, asked for only while "newest upload" is chosen and kept in
// storage.local (subsUploads). The chosen order is saved in storage.sync (subsSort).
(function () {
  const Lib = globalThis.YTFLib;
  const FRESH_MS = 30 * 60 * 1000;
  const RETRY_MS = 5 * 60 * 1000;
  const PARALLEL = 4;

  const MODES = [
    ['youtube', 'sortSubsYouTube', "YouTube's order", ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01']],
    ['az', 'sortSubsAZ', 'A to Z', ['M3 19L7.5 5L12 19', 'M4.6 14h5.8', 'M15 5h6l-6 14h6']],
    ['newest', 'sortSubsNewest', 'Newest upload first', ['M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18z', 'M12 7v5l3.5 2']],
  ];

  let enabled = false;
  let mode = 'youtube';
  let listChannels = () => [];
  let bar = null;
  let uploads = null;    // channel id -> [newest upload, last asked]; null until read
  let loading = false;

  const alive = () => !!chrome.runtime?.id;
  const text = (key, fallback) => (alive() && chrome.i18n.getMessage(key)) || fallback;

  chrome.storage.local.get(['subsUploads'], data => { uploads = data.subsUploads || {}; });

  function icon(paths) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach(d => {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  function build() {
    const root = document.createElement('div');
    root.className = 'ytf-sort';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', text('sortSubsLabel', 'Sort subscriptions'));
    MODES.forEach(([value, key, fallback, paths]) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.dataset.sort = value;
      el.title = text(key, fallback);
      el.setAttribute('aria-label', el.title);
      el.append(icon(paths));
      el.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (!alive() || value === mode) return;
        mode = value;
        YTFStore.save({ subsSort: mode });
        render();
      });
      root.append(el);
    });
    return root;
  }

  // The channel id is in YouTube's data for the entry, which only page.js can read.
  function channelIds(channels) {
    document.dispatchEvent(new Event('ytf-channel-ids'));
    return channels.map(({ name, entry }) => ({ name, entry, id: entry.getAttribute('data-ytf-channel') || '' }));
  }

  async function newestUpload(id) {
    const response = await fetch(`/feeds/videos.xml?channel_id=${id}`, { credentials: 'omit' });
    if (response.status === 404) return 0; // a channel without public videos
    if (!response.ok) throw new Error(response.status);
    return Lib.newestUpload(await response.text());
  }

  async function loadUploads(ids) {
    if (loading || !uploads) return;
    const now = Date.now();
    const due = [...new Set(ids)].filter(id => /^UC[\w-]{22}$/.test(id) && now - (uploads[id]?.[1] || 0) > FRESH_MS);
    if (!due.length) return;
    loading = true;
    const found = {};
    const worker = async () => {
      while (due.length && alive() && enabled && mode === 'newest') {
        const id = due.shift();
        try {
          found[id] = [await newestUpload(id), Date.now()];
        } catch (e) {
          // Offline or refused: keep what is known and ask again in a few minutes.
          found[id] = [uploads[id]?.[0] || 0, Date.now() - FRESH_MS + RETRY_MS];
        }
      }
    };
    bar?.setAttribute('aria-busy', 'true');
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    loading = false;
    if (!alive()) return;
    // All at once, so the list moves one time and not under the mouse for seconds.
    uploads = { ...uploads, ...found };
    chrome.storage.local.set({ subsUploads: uploads });
    render();
  }

  function setOrder(el, value) {
    if (el.style.order !== value) el.style.order = value;
  }

  // Back to YouTube's own list.
  function release(except) {
    document.querySelectorAll('.ytf-sorted').forEach(list => {
      if (list === except) return;
      list.classList.remove('ytf-sorted');
      list.querySelectorAll('ytd-guide-entry-renderer').forEach(entry => {
        setOrder(entry, '');
        entry.classList.remove('ytf-sort-cut');
      });
    });
  }

  function apply(list, channels) {
    release(list);
    list.classList.add('ytf-sorted');
    const sorted = Lib.sortChannels(channels, mode, uploads || {});
    // Folded, YouTube shows as many channels as it has in front of "Show more".
    const more = list.querySelector('ytd-guide-collapsible-entry-renderer');
    const shown = more ? channels.filter(({ entry }) => !more.contains(entry)).length : Infinity;
    const rank = new Map(sorted.map((channel, i) => [channel.entry, i]));
    list.querySelectorAll('ytd-guide-entry-renderer').forEach(entry => {
      if (entry.id === 'header-entry') return;
      const i = rank.get(entry);
      // Channels first, then "Show more" / "Show less" and other entries.
      setOrder(entry, String(i === undefined ? 100000 : i + 1));
      entry.classList.toggle('ytf-sort-cut', i !== undefined && i >= shown);
    });
  }

  function render() {
    if (!alive()) return;
    const channels = enabled ? listChannels() : [];
    const first = channels[0]?.entry;
    if (!first) {
      release();
      bar?.remove();
      bar = null;
      return;
    }

    if (!bar) bar = build();
    // Above the search field of the channel picker, if that is there.
    const list = first.parentElement;
    const tools = list.querySelector(':scope > .ytf-guide-tools');
    if (bar.nextElementSibling !== (tools || first)) list.insertBefore(bar, tools || first);
    bar.querySelectorAll('button').forEach(el => {
      const on = String(el.dataset.sort === mode);
      if (el.getAttribute('aria-pressed') !== on) el.setAttribute('aria-pressed', on);
    });
    if (bar.getAttribute('aria-busy') !== String(loading)) bar.setAttribute('aria-busy', String(loading));

    if (mode === 'youtube') return release();
    const withIds = mode === 'newest' ? channelIds(channels) : channels;
    apply(list, withIds);
    if (mode === 'newest') loadUploads(withIds.map(channel => channel.id));
  }

  function configure(options) {
    enabled = !!options.enabled;
    mode = MODES.some(([value]) => value === options.mode) ? options.mode : 'youtube';
    render();
  }

  globalThis.YTFSort = {
    start(listSidebarChannels) {
      listChannels = listSidebarChannels;
      const timer = setInterval(() => (alive() ? render() : clearInterval(timer)), 1000);
    },
    configure,
  };
})();
