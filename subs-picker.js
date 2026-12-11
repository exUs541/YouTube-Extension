// "Channel picker in Subscriptions": show only the videos of chosen channels on
// youtube.com/feed/subscriptions. YouTube's own feed is filtered: only it knows
// what was hidden on this or another device, and it goes back as far as on the
// phone. Channels are chosen in the sidebar list; a switch above the feed goes
// between all videos, the chosen channels and all but these, with them named
// beside it. The choice is saved in storage.sync (subsView). The subscribed channels, as listed
// in the sidebar, are cached with their pictures in storage.local
// (subsChannels): they get no block button.
(function () {
  const Lib = globalThis.YTFLib;
  const MAX_SYNCED = 100; // keeps subsView below the 8 KB limit of one sync item

  // Line icons (24 x 24).
  const EYE = 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z';
  const PUPIL = 'M12 9a3 3 0 1 1 0 6a3 3 0 0 1 0-6z';
  const ICONS = {
    all: ['M4 4h6v6H4z', 'M14 4h6v6h-6z', 'M4 14h6v6H4z', 'M14 14h6v6h-6z'],
    only: [EYE, PUPIL],
    except: [EYE, PUPIL, 'M4 4l16 16'],
    cross: ['M6 6l12 12', 'M18 6L6 18'],
    search: ['M11 4a7 7 0 1 1 0 14a7 7 0 0 1 0-14z', 'M20 20l-4-4'],
  };

  // The switches above the feed: class, message, its English text, icon, what it sets.
  const MODES = [
    ['ytf-chip-all', 'pickerAll', 'All channels', ICONS.all, { active: false }],
    ['ytf-chip-selected', 'pickerSelected', 'Only selected channels', ICONS.only, { active: true, invert: false }],
    ['ytf-chip-except', 'pickerExcept', 'All but the selected channels', ICONS.except, { active: true, invert: true }],
  ];

  let enabled = false;
  let view = { active: false, invert: false, channels: [] };
  let subscribed = [];             // channels of the sidebar, also from earlier visits
  let cacheRead = false;           // not written before it was read
  let hooks = { onChange: () => {}, listSidebarChannels: () => [] };
  let bar = null;
  let tools = null;                // search field above the sidebar channels

  // False once the extension was reloaded or updated: this script then stays in
  // the open tab without access to it, and must not call into it any more.
  const alive = () => !!chrome.runtime?.id;
  const text = (key, fallback) => (alive() && chrome.i18n.getMessage(key)) || fallback;
  const onSubsPage = () => location.pathname === '/feed/subscriptions';
  const filtering = () => enabled && view.active && view.channels.length > 0 && onSubsPage();

  chrome.storage.local.get(['subsChannels'], data => {
    subscribed = Lib.mergeChannels(data.subsChannels);
    cacheRead = true;
  });

  // YouTube loads the picture of a sidebar entry only once it was in view, so
  // the last one seen is kept.
  const cachedPicture = channel => subscribed.find(c => Lib.sameChannel(c, channel))?.avatar || '';

  function remember(listed) {
    if (!cacheRead || !listed.length || !alive()) return;
    const found = listed.map(({ name, handle, entry }) => ({
      name,
      handle,
      avatar: entry.querySelector('img[src^="https:"]')?.getAttribute('src') || cachedPicture({ name, handle }),
    }));
    // With the whole list at hand, channels no longer followed drop out.
    const next = Lib.mergeChannels(found, listed.partial ? subscribed : []);
    if (JSON.stringify(next) === JSON.stringify(subscribed)) return;
    subscribed = next;
    chrome.storage.local.set({ subsChannels: next });
  }

  const isSubscribed = (name, handle) => Lib.isSelectedChannel(subscribed, name, handle);

  function hides(name, handle) {
    // Cards without a recognisable channel stay visible.
    return filtering() && !!(name || handle) && Lib.isSelectedChannel(view.channels, name, handle) === view.invert;
  }

  function setView(next) {
    if (!alive()) return;
    view = next;
    chrome.storage.sync.set({ subsView: view }, () => void chrome.runtime.lastError);
    hooks.onChange(view);
    render();
  }

  const isChosen = channel => view.channels.some(c => Lib.sameChannel(c, channel));

  const without = channel => view.channels.filter(c => !Lib.sameChannel(c, channel));

  // Adds or removes one channel; the feed is filtered by the chosen ones, if any.
  function choose(channel, on) {
    const channels = on
      ? [...without(channel), { name: channel.name, handle: channel.handle }].slice(-MAX_SYNCED)
      : without(channel);
    setView({ active: channels.length > 0, invert: view.invert && channels.length > 0, channels });
  }

  // The "x" beside a chosen channel: the switch stays where it is.
  function drop(channel) {
    const channels = without(channel);
    const left = channels.length > 0;
    setView({ active: view.active && left, invert: view.invert && left, channels });
  }

  function element(tag, className, content) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (content) el.textContent = content;
    return el;
  }

  function button(className, content, onClick) {
    const el = element('button', className, content);
    el.type = 'button';
    el.addEventListener('click', onClick);
    return el;
  }

  // An icon button; its words are the tooltip.
  function iconButton(className, label, paths, onClick) {
    const el = button(className, '', onClick);
    el.title = label;
    el.setAttribute('aria-label', label);
    el.append(icon(...paths));
    return el;
  }

  // ── Above the feed: the switch and the chosen channels ───
  // Only there once channels are chosen.
  function buildBar() {
    const root = element('div', 'ytf-picker');
    const chips = element('div', 'ytf-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', text('pickerLabel', 'Channels shown'));
    chips.append(...MODES.map(([className, key, fallback, paths, change]) =>
      iconButton(`ytf-chip ${className}`, text(key, fallback), paths, () => setView({ ...view, ...change }))));
    const chosen = element('ul', 'ytf-chosen');
    chosen.setAttribute('aria-label', text('pickerChosen', 'Selected channels'));
    root.append(chips, chosen);
    return root;
  }

  // The chosen channels: picked in the sidebar, removed here or there.
  function showChosen() {
    const list = bar.querySelector('.ytf-chosen');
    list.classList.toggle('ytf-chosen-idle', !view.active);
    list.classList.toggle('ytf-chosen-excluded', view.invert);
    const channels = view.channels.map(({ name, handle }) =>
      ({ name, handle, avatar: cachedPicture({ name, handle }) }));
    // Write only on change: YouTube's observers watch the page.
    const state = JSON.stringify(channels);
    if (list.ytfShown === state) return;
    list.ytfShown = state;
    list.replaceChildren(...channels.map(({ name, handle, avatar }) => {
      const picture = element(avatar ? 'img' : 'span', 'ytf-avatar', avatar ? '' : [...name][0].toUpperCase());
      if (avatar) Object.assign(picture, { src: avatar, alt: '' });
      picture.setAttribute('aria-hidden', 'true');
      const label = text('pickRemove', 'Remove from your selection');
      const remove = iconButton('ytf-chosen-remove', label, ICONS.cross, () => drop({ name, handle }));
      remove.setAttribute('aria-label', `${label}: ${name}`);
      const item = element('li');
      item.append(picture, element('span', 'ytf-chosen-name', name), remove);
      return item;
    }));
  }

  function updateBar() {
    const mode = !view.active ? 'all' : view.invert ? 'except' : 'selected';
    ['all', 'selected', 'except'].forEach(name =>
      bar.querySelector(`.ytf-chip-${name}`).setAttribute('aria-pressed', String(name === mode)));
    showChosen();
  }

  // ── The sidebar: a search field and one checkbox per channel ─
  function icon(...paths) {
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

  // The button lies on top of YouTube's entry, outside its link, so a click
  // does not open the channel.
  function pickButton(entry) {
    const pick = button('ytf-pick', '', event => {
      event.preventDefault();
      event.stopPropagation();
      // Read now: YouTube reuses entries.
      const channel = hooks.listSidebarChannels().find(item => item.entry === entry);
      if (channel) choose(channel, !isChosen(channel));
    });
    pick.append(icon('M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M8 12.5l3 3 5-6'));
    return pick;
  }

  function buildTools() {
    const root = element('div', 'ytf-guide-tools');
    const search = element('input', 'ytf-guide-search');
    search.type = 'search';
    search.title = text('pickerSearch', 'Search channels');
    search.setAttribute('aria-label', search.title);
    search.addEventListener('input', () => filterSidebar(hooks.listSidebarChannels()));
    search.addEventListener('keydown', event => {
      event.stopPropagation(); // YouTube's keyboard shortcuts and drawer
      if (event.key === 'Escape') {
        search.value = '';
        filterSidebar(hooks.listSidebarChannels());
      }
    });
    const field = element('div', 'ytf-guide-field');
    field.append(icon(...ICONS.search), search);
    const clear = iconButton('ytf-guide-clear', text('pickerClear', 'Clear selection'), ICONS.cross,
      () => setView({ active: false, invert: false, channels: [] }));
    root.append(field, clear);
    return root;
  }

  function filterSidebar(items) {
    const query = Lib.searchKey(tools?.querySelector('input').value || '');
    document.querySelectorAll('.ytf-guide-searching').forEach(el => el.classList.remove('ytf-guide-searching'));
    // While searching, channels behind "Show more" take part too.
    if (query) tools.closest('ytd-guide-section-renderer')?.classList.add('ytf-guide-searching');
    items.forEach(({ entry, name }) => {
      entry.classList.toggle('ytf-nomatch', !!query && !Lib.searchKey(name).includes(query));
    });
  }

  function renderSidebar(items) {
    const entries = new Set(items.map(item => item.entry));
    document.querySelectorAll('.ytf-pickable').forEach(entry => {
      if (entries.has(entry)) return;
      entry.classList.remove('ytf-pickable', 'ytf-nomatch');
      entry.querySelector(':scope > .ytf-pick')?.remove();
    });

    items.forEach(item => {
      let pick = item.entry.querySelector(':scope > .ytf-pick');
      if (!pick) {
        pick = pickButton(item.entry);
        item.entry.classList.add('ytf-pickable');
        item.entry.append(pick);
      }
      const on = String(isChosen(item));
      const label = on === 'true'
        ? text('pickRemove', 'Remove from your selection')
        : text('pickAdd', 'Add to your selection');
      if (pick.getAttribute('aria-pressed') !== on) pick.setAttribute('aria-pressed', on);
      if (pick.title !== label) {
        pick.title = label;
        pick.setAttribute('aria-label', `${label}: ${item.name}`);
      }
    });

    const first = items[0]?.entry;
    if (!first) {
      tools?.remove();
      tools = null;
      document.querySelectorAll('.ytf-guide-searching').forEach(el => el.classList.remove('ytf-guide-searching'));
      return;
    }
    if (!tools) tools = buildTools();
    if (tools.nextElementSibling !== first) first.parentElement.insertBefore(tools, first);
    tools.querySelector('.ytf-guide-clear').hidden = !view.channels.length;
    filterSidebar(items);
  }

  // Keeps the sidebar controls and the switch above the feed in place.
  function render() {
    const listed = hooks.listSidebarChannels();
    remember(listed);
    renderSidebar(enabled ? listed : []);
    document.body.classList.toggle('ytf-subs-filtering', filtering());
    if (!enabled || !onSubsPage() || !view.channels.length) {
      bar?.remove();
      bar = null;
      return;
    }
    // Above the videos: grid layout, or list layout.
    const contents = document.querySelector(
      'ytd-browse[page-subtype="subscriptions"] ytd-rich-grid-renderer > #contents, ' +
      'ytd-browse[page-subtype="subscriptions"] ytd-section-list-renderer > #contents'
    );
    if (!contents) return;
    if (!bar) bar = buildBar();
    if (bar.nextElementSibling !== contents) contents.parentElement.insertBefore(bar, contents);
    updateBar();
  }

  function configure(options) {
    enabled = !!options.enabled;
    view = {
      active: !!options.view?.active,
      invert: !!options.view?.invert,
      channels: Array.isArray(options.view?.channels) ? options.view.channels.filter(c => c?.name) : [],
    };
    render();
  }

  globalThis.YTFPicker = {
    start(callbacks) {
      hooks = callbacks;
      const timer = setInterval(() => (alive() ? render() : clearInterval(timer)), 1000);
    },
    configure, render, hides, isSubscribed,
  };
})();
