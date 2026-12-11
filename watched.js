// "Hide watched videos": remembers watched videos and tells content.js which
// cards to hide.
//
// A video counts as watched when
//   - YouTube draws its red progress bar far enough (the bar comes from the
//     account's watch history, so it includes videos watched on the phone),
//   - it was played far enough in this browser,
//   - it was marked with the check button on a card, or
//   - the user used YouTube's own "Hide" / "Not interested" on it.
//
// With "Check button also hides on YouTube" the button also runs YouTube's own
// "Hide", so that the video leaves Subscriptions on every device.
//
// The full list is kept in storage.local; the newest ids also go to storage.sync.
(function () {
  const Lib = globalThis.YTFLib;
  const CHUNK_KEYS = ['ytfW0', 'ytfW1', 'ytfW2', 'ytfW3', 'ytfW4', 'ytfW5'];
  const PER_CHUNK = 700; // 7700 characters, below the 8 KB limit of one sync item
  const CARD_SELECTOR = 'ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ' +
    'ytd-compact-video-renderer, yt-lockup-view-model, ytd-rich-grid-media, ' +
    'ytd-reel-item-renderer, ytm-shorts-lockup-view-model';
  const PROGRESS_SELECTOR =
    'yt-thumbnail-overlay-progress-bar-view-model [class*="WatchedProgressBarSegment"], ' +
    'ytd-thumbnail-overlay-resume-playback-renderer #progress';
  const THUMBNAIL_SELECTOR = 'yt-thumbnail-view-model, ytd-thumbnail, a#thumbnail';
  // The button sits where YouTube puts its own ones: below them in the top right
  // corner of the thumbnail ("Watch later", "Add to queue"). The video preview
  // has a column of its own ("Mute", captions) and gets a button there.
  const BUTTON_SIZE = 32, EDGE = 4;
  const PREVIEW_COLUMN = 'ytd-video-preview .ytInlinePlayerControlsTopRightControls';
  const PREVIEW_LINK = 'ytd-video-preview a[href^="/watch"], ytd-video-preview a[href^="/shorts/"]';
  const DISMISS_TEXT = /^(hide|ausblenden|not interested|kein interesse)$/i;
  const UNDO_TEXT = /^(undo|rückgängig)$/i;
  const TOAST_MS = 6000;         // how long "Undo" is offered
  const UNDO_MS = TOAST_MS + 500;
  const PENDING_MAX = 500;

  let enabled = false;
  let threshold = 80;
  let loaded = false;
  let ids = new Set();           // insertion order = age
  const removed = new Set();     // unmarked here: must not come back by merging
  let saveTimer = null;
  let toastTimer = null;
  // content.js: judge every card again; hide more without moving the page;
  // bring cards back without moving the page.
  let page = { refilter() {}, hide() {}, show() {} };
  let pointed = null;            // card under the pointer: its button shows
  let lastMenu = null;           // card whose menu was opened last
  let lastDismissed = null;
  let playing = { id: '', seconds: 0, position: null };
  let buttonHides = false;       // "Check button also hides on YouTube"
  let alsoOnYouTube = false;     // "Also hide played videos on YouTube"
  // Marked with the check button and not hidden on YouTube (yet): YouTube only
  // offers "Hide" on a video's card in Subscriptions.
  let pending = new Set();
  const failed = new Set();      // ids YouTube offered no "Hide" for
  const waiting = new Set();     // ids about to be hidden there
  const sentToYouTube = new Set();

  const text = (key, fallback) => (chrome.runtime?.id && chrome.i18n.getMessage(key)) || fallback;

  // ── Storage ──────────────────────────────────────────────
  function load() {
    chrome.storage.local.get(['watchedVideos', 'watchedClearSeen', 'watchedPending'], local => {
      chrome.storage.sync.get([...CHUNK_KEYS, 'watchedClearedAt'], sync => {
        const clearedAt = sync.watchedClearedAt || 0;
        const clearedElsewhere = clearedAt > (local.watchedClearSeen || 0);
        const own = clearedElsewhere ? [] : local.watchedVideos || [];
        const synced = Lib.fromChunks(CHUNK_KEYS.map(key => sync[key]));
        ids = new Set(Lib.mergeIds(own, Lib.mergeIds(synced, [...ids])));
        pending = new Set(clearedElsewhere ? [] : [...(local.watchedPending || []), ...pending]);
        // Keep the local list complete, e.g. with ids from another device.
        if (clearedElsewhere || ids.size > own.length) {
          chrome.storage.local.set({ watchedVideos: [...ids], watchedClearSeen: clearedAt });
        }
        loaded = true;
        page.refilter();
      });
    });
  }

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!chrome.runtime?.id) return; // extension reloaded
      chrome.storage.local.get(['watchedVideos'], local => {
        const list = Lib.mergeIds(local.watchedVideos, [...ids]).filter(id => !removed.has(id));
        ids = new Set(list);
        chrome.storage.local.set({ watchedVideos: list });
        const chunks = Lib.toChunks(list, PER_CHUNK, CHUNK_KEYS.length);
        const data = {};
        CHUNK_KEYS.forEach((key, i) => { data[key] = chunks[i] || ''; });
        // The sync quota is shared with the settings: the local list stays complete.
        chrome.storage.sync.set(data, () => void chrome.runtime.lastError);
      });
    }, 1000);
  }

  function savePending() {
    chrome.storage.local.set({ watchedPending: [...pending].slice(-PENDING_MAX) });
  }

  function mark(id) {
    if (!id || ids.has(id)) return;
    removed.delete(id);
    ids.add(id);
    save();
  }

  function unmark(id) {
    removed.add(id);
    ids.delete(id);
    save();
    if (pending.delete(id)) savePending();
  }

  // Keeps this tab in step with other tabs, other devices, imports and "Forget".
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.watchedClearedAt) {
      clearTimeout(saveTimer);
      removed.clear();
      ids = new Set();
      pending = new Set();
      // "Forget" may come from another device: the local list has to go too, or
      // the next save would bring it back everywhere.
      const clearedAt = changes.watchedClearedAt.newValue;
      if (clearedAt) {
        chrome.storage.local.set({ watchedVideos: [], watchedPending: [], watchedClearSeen: clearedAt });
      }
      page.show();
      return;
    }
    if (area === 'local' && changes.watchedPending) {
      pending = new Set(changes.watchedPending.newValue || []);
    }
    let added = [];
    let gone = [];
    if (area === 'local' && changes.watchedVideos) {
      const before = new Set(changes.watchedVideos.oldValue || []);
      const after = new Set(changes.watchedVideos.newValue || []);
      added = [...after].filter(id => !before.has(id));
      gone = [...before].filter(id => !after.has(id)); // unmarked elsewhere
    } else if (area === 'sync') {
      added = Lib.fromChunks(CHUNK_KEYS.map(key => changes[key]?.newValue))
        .filter(id => !removed.has(id));
    }
    const news = added.filter(id => !ids.has(id));
    const lost = gone.filter(id => ids.has(id));
    news.forEach(id => { removed.delete(id); ids.add(id); });
    lost.forEach(id => ids.delete(id));
    if (lost.length) page.show();
    else if (news.length) page.hide();
  });

  // ── Cards ────────────────────────────────────────────────
  function cardVideoId(card) {
    const link = card.querySelector('a[href^="/watch"], a[href^="/shorts/"]');
    return Lib.videoIdFromHref(link?.getAttribute('href'));
  }

  function progressPercent(card) {
    let max = null;
    card.querySelectorAll(PROGRESS_SELECTOR).forEach(bar => {
      const percent = Lib.widthPercent(bar.getAttribute('style'));
      if (percent !== null && (max === null || percent > max)) max = percent;
    });
    return max;
  }

  // YouTube's own "Hide" takes the video out of Subscriptions on every device.
  // page.js runs it, and only on that page: elsewhere the same menu entry reads
  // "Not interested" and changes the recommendations. It waits as long as "Undo"
  // is offered. A video marked elsewhere is hidden once it shows up there.
  const wantsHide = id => (pending.has(id) ? buttonHides : alsoOnYouTube);

  function hideOnYouTube(card, id) {
    if (!wantsHide(id) || waiting.has(id) || sentToYouTube.has(id)) return;
    if (location.pathname !== '/feed/subscriptions') return;
    waiting.add(id);
    setTimeout(() => {
      waiting.delete(id);
      if (!chrome.runtime?.id || !enabled) return;
      if (!wantsHide(id) || !ids.has(id) || !card.isConnected || cardVideoId(card) !== id) return;
      // YouTube may have moved on, and reused the card elsewhere.
      if (location.pathname !== '/feed/subscriptions' ||
          !card.closest('ytd-browse[page-subtype="subscriptions"]')) return;
      card.removeAttribute('data-ytf-hide-sent');
      card.dispatchEvent(new CustomEvent('ytf-hide-on-youtube', { bubbles: true }));
      if (card.hasAttribute('data-ytf-hide-sent')) {
        sentToYouTube.add(id);
        if (pending.delete(id)) savePending();
      } else if (pending.has(id) && !failed.has(id)) {
        failed.add(id); // say it once: it is still shown on other devices
        showToast(text('hideFailed', 'YouTube could not hide this video'));
      }
    }, UNDO_MS);
  }

  // True if the card has to be hidden. Watched videos are remembered on every
  // page, but stay visible in the user's own lists (history, playlists).
  function check(card) {
    if (!enabled || !loaded) return false;
    const id = cardVideoId(card);
    if (!id) return false;
    if (!ids.has(id)) {
      const percent = progressPercent(card);
      if (percent === null || percent < threshold) return false;
      mark(id);
    }
    hideOnYouTube(card, id);
    return !Lib.isOwnCollectionPage(location.pathname);
  }

  // ── Check button on a card ───────────────────────────────
  function checkIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const path = document.createElementNS(ns, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', 'M20 6 9 17l-5-5');
    svg.appendChild(path);
    return svg;
  }

  function buttonTitle() {
    return buttonHides ? text('markWatchedHide', 'Mark as watched and hide on YouTube')
      : text('markWatched', 'Mark as watched (never show again)');
  }

  function nameButton(button) {
    button.title = buttonTitle();
    button.setAttribute('aria-label', button.title);
  }

  // `videoId` is read on the click: YouTube reuses cards and the preview.
  function checkButton(className, videoId) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    nameButton(button);
    button.appendChild(checkIcon());
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation(); // the preview below is a link
      const id = videoId();
      if (!id) return;
      mark(id);
      pending.add(id);
      savePending();
      page.hide();
      showToast(buttonHides && location.pathname !== '/feed/subscriptions'
        ? text('markedWatchedLater', 'Marked as watched. Open Subscriptions to hide it on YouTube')
        : text('markedWatched', 'Marked as watched'), id);
    });
    // A click must not give the button the focus: the browser would keep this
    // button, which is about to disappear, in place by scrolling.
    button.addEventListener('mousedown', event => event.preventDefault());
    return button;
  }

  function addButton(card) {
    if (!enabled || !loaded || Lib.isOwnCollectionPage(location.pathname)) return;
    if (card.parentElement?.closest(CARD_SELECTOR)) return; // one button per video
    if (!cardVideoId(card)) return;
    card.classList.add('ytf-has-watched-btn'); // YouTube may rewrite a card's classes
    if (card.querySelector(':scope > .ytf-watched-btn')) return;

    const button = checkButton('ytf-watched-btn', () => cardVideoId(card));
    button.addEventListener('focus', () => placeButton(card));
    card.appendChild(button);
  }

  // ── Showing the button ───────────────────────────────────
  function previewColumn() {
    const column = document.querySelector(PREVIEW_COLUMN);
    return column?.getBoundingClientRect().width ? column : null;
  }

  // The box around the button is YouTube's, with its size, circle and spacing.
  function addPreviewButton() {
    const column = previewColumn();
    if (!column || Lib.isOwnCollectionPage(location.pathname) ||
        column.querySelector('.ytf-preview-watched')) return;
    const box = document.createElement('div');
    box.className = 'ytInlinePlayerControlsTopRightControlsCircleButton ytf-preview-watched';
    box.append(checkButton('ytf-preview-btn', () =>
      Lib.videoIdFromHref(document.querySelector(PREVIEW_LINK)?.getAttribute('href'))));
    column.append(box);
  }

  // Puts the button below YouTube's ones in the corner of the thumbnail, which
  // in lists is not the corner of the card.
  function placeButton(card) {
    const button = card.querySelector(':scope > .ytf-watched-btn');
    const thumbnail = card.querySelector(THUMBNAIL_SELECTOR);
    if (!button || !thumbnail) return;
    const outer = card.getBoundingClientRect();
    const inner = thumbnail.getBoundingClientRect();
    if (!inner.width) return;
    // Under the preview, the button in the preview's column takes over.
    const preview = previewColumn()?.getBoundingClientRect();
    button.classList.toggle('ytf-covered', !!preview && preview.right > inner.left &&
      preview.left < inner.right && preview.bottom > inner.top && preview.top < inner.bottom);

    let top = inner.top + EDGE;
    card.querySelectorAll('button:not(.ytf-watched-btn), ytd-thumbnail-overlay-toggle-button-renderer').forEach(other => {
      const box = other.getBoundingClientRect();
      // Right edge only: YouTube widens these buttons to show their label.
      if (box.width && box.right > inner.right - 16 && box.right <= inner.right + 4 &&
          box.top >= inner.top - 4 && box.top < inner.top + 80) {
        top = Math.max(top, box.bottom + EDGE);
      }
    });
    button.style.top = `${top - outer.top}px`;
    button.style.left = `${inner.right - outer.left - EDGE - BUTTON_SIZE}px`;
    button.style.right = 'auto';
  }

  // CSS :hover is not enough: YouTube's preview lies over the card while it plays.
  function onPointer(event) {
    if (!enabled) return;
    let card = event.target.closest?.('.ytf-has-watched-btn') || null;
    if (!card) {
      // A card YouTube filled or restyled after it was looked at.
      let outer = event.target.closest?.(CARD_SELECTOR);
      while (outer?.parentElement?.closest(CARD_SELECTOR)) outer = outer.parentElement.closest(CARD_SELECTOR);
      if (outer && !outer.hidden) addButton(outer);
      card = outer?.classList.contains('ytf-has-watched-btn') ? outer : null;
    }
    if (!card && pointed && event.target.closest?.('ytd-video-preview')) card = pointed;
    if (card === pointed && card?.classList.contains('ytf-pointed')) return;
    pointed?.classList.remove('ytf-pointed');
    pointed = card;
    if (!card) return;
    placeButton(card);
    card.classList.add('ytf-pointed');
  }
  document.addEventListener('pointerover', onPointer, true);
  document.addEventListener('pointermove', onPointer, { capture: true, passive: true });

  // YouTube adds its buttons and the preview a moment after the pointer arrives,
  // without further pointer events: follow along.
  const follow = setInterval(() => {
    if (!chrome.runtime?.id) return clearInterval(follow); // extension reloaded
    if (!enabled || !loaded) return;
    addPreviewButton();
    if (pointed?.isConnected) placeButton(pointed);
  }, 150);

  // With `undoId`, the message offers "Undo" for that video.
  function showToast(message, undoId) {
    document.querySelector('.ytf-toast')?.remove();
    clearTimeout(toastTimer);

    const toast = document.createElement('div');
    toast.className = 'ytf-toast';
    toast.setAttribute('role', 'status');
    const label = document.createElement('span');
    label.textContent = message;
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.textContent = text('undo', 'Undo');
    undo.addEventListener('click', () => {
      toast.remove();
      unmark(undoId);
      page.show();
    });
    toast.append(label);
    if (undoId) toast.append(undo);
    document.body.appendChild(toast);
    toastTimer = setTimeout(() => toast.remove(), TOAST_MS);
  }

  // ── YouTube's own "Hide" / "Not interested" ──────────────
  // It only affects one feed on YouTube's side; remembering the video applies it
  // everywhere. Only real clicks count, not the ones of "Sync Hide with YouTube".
  document.addEventListener('click', event => {
    if (!enabled || !event.isTrusted) return;
    const target = event.composedPath()[0];
    if (!target?.closest) return;

    const menuButton = target.closest('ytd-menu-renderer, [class*="MetadataViewModelMenuButton"]');
    const card = menuButton?.closest(CARD_SELECTOR);
    if (card) {
      lastMenu = { id: cardVideoId(card), at: Date.now() };
      return;
    }

    const item = target.closest('yt-list-item-view-model, ytd-menu-service-item-renderer');
    if (item && lastMenu?.id && DISMISS_TEXT.test(item.textContent.trim()) && Date.now() - lastMenu.at < 60000) {
      lastDismissed = lastMenu.id;
      mark(lastMenu.id);
      lastMenu = null;
      return;
    }

    const button = target.closest('button');
    if (button && lastDismissed && UNDO_TEXT.test(button.textContent.trim()) && !button.closest('.ytf-toast')) {
      unmark(lastDismissed);
      lastDismissed = null;
    }
  }, true);

  // ── Playback in this browser ─────────────────────────────
  function trackPlayback() {
    const id = Lib.videoIdFromLocation(location.pathname, location.search);
    if (id !== playing.id) {
      // Right after a navigation the player can still hold the previous video.
      playing = { id, seconds: 0, position: null };
      return;
    }
    const player = document.querySelector(location.pathname.startsWith('/shorts/') ? '#shorts-player' : '#movie_player');
    const video = player?.querySelector('video');
    // A paused or ended video does not move, so it adds nothing below.
    if (!id || !video ||
        player.classList.contains('ad-showing') || player.querySelector('.ytp-time-display.ytp-live')) {
      playing.position = null;
      return;
    }
    const { currentTime, duration, playbackRate } = video;
    if (!Number.isFinite(duration) || duration <= 0) return;

    // Count what really played, so that skipping to the end is not enough.
    const step = playing.position === null ? 0 : currentTime - playing.position;
    if (step > 0 && step <= 3 * Math.max(1, playbackRate)) playing.seconds += step;
    playing.position = currentTime;

    if (currentTime / duration * 100 >= threshold && playing.seconds >= Math.min(10, duration / 2)) mark(id);
  }

  // Watched videos among the suggestions at the end of a video.
  function hideEndscreenSuggestions() {
    document.querySelectorAll('a.ytp-videowall-still, a.ytp-modern-videowall-still').forEach(link => {
      const hide = ids.has(Lib.videoIdFromHref(link.getAttribute('href')));
      if (hide) link.style.display = 'none';
      else if (link.style.display === 'none') link.style.display = '';
    });
  }

  const watching = setInterval(() => {
    if (!chrome.runtime?.id) return clearInterval(watching);
    if (!enabled || !loaded) return;
    trackPlayback();
    hideEndscreenSuggestions();
  }, 2000);

  // ── Settings ─────────────────────────────────────────────
  function cleanup() {
    document.querySelectorAll('.ytf-watched-btn, .ytf-preview-watched, .ytf-toast').forEach(el => el.remove());
    document.querySelectorAll('.ytf-has-watched-btn')
      .forEach(el => el.classList.remove('ytf-has-watched-btn', 'ytf-pointed'));
    pointed = null;
    document.querySelectorAll('a.ytp-videowall-still, a.ytp-modern-videowall-still')
      .forEach(link => { link.style.display = ''; });
    document.body.classList.remove('ytf-hide-watched');
  }

  function configure(options) {
    enabled = !!options.enabled;
    buttonHides = enabled && !!options.buttonHides;
    alsoOnYouTube = enabled && !!options.alsoOnYouTube;
    document.querySelectorAll('.ytf-watched-btn, .ytf-preview-btn').forEach(nameButton);
    threshold = Number(options.threshold) || 80;
    if (!enabled) { cleanup(); return; }
    document.body.classList.add('ytf-hide-watched');
    if (!loaded) load();
  }

  globalThis.YTFWatched = {
    PROGRESS_SELECTOR,
    CARD_SELECTOR,
    start(hooks) { page = hooks; },
    configure, check, addButton,
  };
})();
