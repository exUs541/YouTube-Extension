/**
 * ============================================================
 * YouTube Video Filter (Enhanced) – content.js
 * Version: 4.3.2
 * ============================================================
 *
 * WHAT DOES THIS FILE DO?
 * ----------------------
 * This file is the "Content Script". It is automatically injected
 * by Chrome into every YouTube page as soon as you are there.
 * This means: When you visit youtube.com, this code runs
 * invisibly in the background and modifies the page according to your settings.
 *
 * WIE KANNST DU DEN CODE ANPASSEN?
 * ----------------------------------
 * Jede Funktion ist einzeln dokumentiert. Wenn du etwas ändern möchtest,
 * suche die entsprechende Funktion (z.B. mit STRG+F) und lies dort den Kommentar.
 *
 * WICHTIGE CSS-SELEKTOREN – Cheatsheet:
 * - 'ytd-compact-video-renderer'  → Ein einzelnes Video in der Seitenleiste auf der Video-Seite
 * - 'ytd-rich-item-renderer'       → Ein einzelnes Video auf der Startseite (großes Grid)
 * - 'ytd-video-renderer'           → Ein Video in den Suchergebnissen
 * - 'ytd-thumbnail'                → Der Thumbnail-Bereich (Preview-Bild) eines Videos
 * - 'ytd-channel-name'             → Das Element, das den Kanalnamen enthält
 * - '.ytf-block-btn'               → UNSER eigenes 🚫-Schaltflächen-Element
 * ============================================================
 */

(function() {

  // ════════════════════════════════════════════════════════════
  // SCHRITT 1: EINSTELLUNGEN SPEICHERN (im RAM, nicht dauerhaft)
  // ════════════════════════════════════════════════════════════
  //
  // Hier speichern wir die aktuellen Einstellungen des Benutzers.
  // Diese Variable wird beim Laden aus chrome.storage.sync befüllt.
  // Das ist wie ein "Zwischenspeicher" – Änderungen hier werden NICHT
  // automatisch gespeichert. Dazu braucht man chrome.storage.sync.set().
  //
  // FELDER:
  // - detoxSettings:    Globale Ein/Aus-Schalter (z.B. hideShorts, hideComments)
  // - sidepanelSettings: Einstellungen für die Seitenleiste (z.B. hideExplore)
  // - channelRules:     Array mit Feineinstellungen pro Kanal
  // - blockedChannels:  Array mit komplett blockierten Kanälen (Objekte: {handle, name, addedAt})
  //
  let settings = {
    detoxSettings:    {},
    sidepanelSettings:{},
    channelRules:     [],
    blockedVideos:    [],
    blockedChannels:  [],
    subsView:         {}
  };

  // Master switch: when false, all filter/UI functions below no-op.
  // Kept separate from `settings` because loadSettings() returns early
  // (without touching `settings`) as soon as the extension is disabled.
  let extensionEnabled = true;

  // ════════════════════════════════════════════════════════════
  // STEP 1: LOAD SETTINGS FROM BROWSER
  // ════════════════════════════════════════════════════════════
  //
  // This function reads the saved settings from the browser
  // and then starts all filter functions.
  //
  function loadSettings() {
    // Chrome reads the following keys from sync storage (cross-device):
    YTFStore.load(
      ['detoxSettings', 'sidepanelSettings', 'channelRules', 'blockedVideos', 'blockedChannels', 'extensionEnabled', 'subsView', 'subsSort'],
      (data) => {

        // If the extension is disabled → undo everything and stop
        if (data.extensionEnabled === false) {
          console.log('[YouTube Filter] Extension is DISABLED. Skipping all filters.');
          extensionEnabled = false;
          disableAll();
          return;
        }
        extensionEnabled = true;

        // Copy data into settings variable (with empty defaults as fallback)
        settings.detoxSettings    = data.detoxSettings    || {};
        settings.sidepanelSettings= data.sidepanelSettings|| {};
        settings.channelRules     = data.channelRules     || [];
        settings.blockedVideos    = data.blockedVideos    || [];
        settings.subsView         = data.subsView         || {};

        // IMPORTANT: blockedChannels can contain old string entries or new objects.
        // We normalize everything to objects with { handle, name }.
        settings.blockedChannels = (data.blockedChannels || []).map(b =>
          typeof b === 'string'
            ? { handle: b, name: b }   // Old entry: String → convert to object
            : b                         // New entry: already an object
        );

        // Call functions that filter the page:
        initBaseStyles();       // Set up CSS classes for hiding
        updateContextualUI();   // Apply classes to <body> (hide-shorts, etc.)
        YTFWatched.configure({
          enabled: settings.detoxSettings.hideWatched,
          threshold: settings.detoxSettings.watchedThreshold,
          // Up to 4.5.3 "Also hide on YouTube" covered the check button too.
          buttonHides: settings.detoxSettings.watchedButtonHide ?? settings.detoxSettings.watchedHideOnYouTube,
          alsoOnYouTube: settings.detoxSettings.watchedHideOnYouTube
        });
        YTFPicker.configure({ enabled: settings.detoxSettings.subsPicker, view: settings.subsView });
        YTFSort.configure({ enabled: settings.sidepanelSettings.sortSubs, mode: data.subsSort });
        refilter();             // Filter all videos on the page
        if (settings.sidepanelSettings.autoExpandSubs) autoExpandSubscriptions();
        settingsLoaded = true;
        replaceLogoIcon();
        scheduleSubCount();     // Show / hide the subscription counter
        updatePip();
        updateSwap();
        updateTitles();
      }
    );
  }

  // Wenn sich die Einstellungen im Popup ändern → Seite sofort neu filtern
  // These keys are data, not settings: their modules handle changes themselves.
  const DATA_KEYS = ['watchedVideos', 'watchedClearSeen', 'watchedPending', 'subsChannels', 'touchedNew', 'syncFailed', 'subsUploads'];
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && !Object.keys(changes).every(key => DATA_KEYS.includes(key))) loadSettings();
    // Channel choice and sidebar order, changed on another device or tab.
    else if (area === 'sync' && (changes.subsView || changes.subsSort)) loadSettings();
  });

  YTFWatched.start({
    refilter,
    hide: () => keepPosition(filterAll),
    show: () => keepPosition(refilter),
  });
  YTFPicker.start({
    listSidebarChannels,
    onChange(view) {
      settings.subsView = view;
      refilter();
    }
  });

  YTFSort.start(listSidebarChannels);

  // Beim ersten Laden der Seite → Einstellungen laden
  loadSettings();


  // ════════════════════════════════════════════════════════════
  // STEP 2: INSERT CSS STYLES (The "Hide System")
  // ════════════════════════════════════════════════════════════
  //
  // We insert a <style> tag into the YouTube page.
  // In it, we define CSS rules that hide specific elements,
  // IF the <body> has certain classes (e.g., "hide-shorts").
  //
  // HOW DOES IT WORK?
  // body.hide-shorts [...] { display: none !important; }
  //   → If <body class="hide-shorts">, the element becomes invisible.
  //   → updateContextualUI() sets/removes these classes dynamically.
  //
  function initBaseStyles() {
    // Check if the style tag already exists (so we don't insert it twice)
    let styleEl = document.getElementById('yt-filter-priority-styles');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'yt-filter-priority-styles';
      styleEl.textContent = `
        /* ── Globale Ausblend-Klassen ───────────────────────── */
        /* Startseiten-Feed ausblenden */
        body.hide-home-feed ytd-browse[page-type="home"] #primary { display: none !important; }

        /* Empfohlene Videos (Seitenleiste beim Video) ausblenden.
           While swapped, the right column holds the comments and must stay. */
        body.hide-sidebar:not(.ytf-swap-active) #secondary.ytd-watch-flexy,
        body.hide-sidebar.ytf-swap-active ytd-watch-next-secondary-results-renderer { display: none !important; }

        /* Kommentare ausblenden */
        body.hide-comments #comments { display: none !important; }

        /* ── Comments beside the video, recommendations below it ── */
        /* The column spans the whole page height, so the comments can stick. */
        body.ytf-swap-active ytd-watch-flexy #secondary { align-self: stretch !important; }
        body.ytf-swap-active ytd-watch-flexy #secondary-inner { height: 100%; }
        /* The box ends at the bottom of the window (height set by fitComments),
           so reading the comments never scrolls the video away. */
        body.ytf-swap-active #secondary-inner > ytd-comments#comments {
            position: sticky;
            top: calc(var(--ytd-masthead-height, 56px) + 12px);
            max-height: var(--ytf-comments-height, 60vh);
            overflow-y: auto;
            overscroll-behavior: contain;
            scrollbar-width: thin;
            margin: 0;
        }
        /* A long playlist must leave room for the comments. */
        body.ytf-swap-active ytd-watch-flexy #secondary-inner > #playlist { max-height: 42vh !important; }
        /* Theater mode: the video makes room and the right column moves up beside it. */
        body.ytf-swap-theater ytd-watch-flexy #full-bleed-container {
            width: calc(100% - var(--ytf-column-width) - 16px) !important; /* 16px gap */
            min-width: 0 !important;
        }
        body.ytf-swap-theater ytd-watch-flexy #secondary { margin-top: calc(-1 * var(--ytf-column-lift)) !important; }
        body.ytf-swap-active #below ytd-watch-next-secondary-results-renderer { margin-top: 16px; }
        /* Below the video YouTube draws each recommendation very large:
           show smaller cards, two per row where there is room. */
        body.ytf-swap-active #below ytd-watch-next-secondary-results-renderer ytd-item-section-renderer > #contents {
            display: grid;
            grid-template-columns: repeat(auto-fill, minmax(min(420px, 100%), 1fr));
            grid-auto-flow: row dense; /* no gap beside full-width inserts */
            column-gap: 16px;
        }
        body.ytf-swap-active #below ytd-watch-next-secondary-results-renderer ytd-item-section-renderer > #contents > :not(yt-lockup-view-model, ytd-compact-video-renderer) {
            grid-column: 1 / -1;
        }
        body.ytf-swap-active #below ytd-watch-next-secondary-results-renderer ytd-item-section-renderer > #contents > yt-lockup-view-model {
            margin: 0 0 8px !important;
        }
        body.ytf-swap-active #below ytd-watch-next-secondary-results-renderer a.ytLockupViewModelContentImage {
            width: 200px !important;
        }

        /* ── Picture-in-Picture Mode ── */
        body.ytf-pip-active ytd-player {
            position: fixed !important;
            bottom: 20px !important;
            right: 20px !important;
            width: 400px !important;
            height: 225px !important;
            min-width: unset !important;
            min-height: unset !important;
            z-index: 9999 !important;
            box-shadow: 0 10px 30px rgba(0,0,0,0.5) !important;
            border-radius: 12px !important;
            overflow: hidden !important;
            transform: none !important;
        }

        /* ── Shorts ausblenden (mehrere Selektoren für Robustheit) ── */
        /* Shorts in der Sidebar-Navigation */
        body.hide-shorts ytd-guide-entry-renderer:has(a[href*="/shorts"]),
        body.hide-shorts ytd-guide-entry-renderer:has(path[d^="m13.467 1.19"]),
        body.hide-shorts ytd-mini-guide-entry-renderer:has(path[d^="m13.467 1.19"]),
        body.hide-shorts ytd-mini-guide-entry-renderer:has(a[href*="/shorts"]),
        /* Shorts-Regalzeile im Feed */
        body.hide-shorts ytd-rich-shelf-renderer[is-shorts],
        body.hide-shorts ytd-reel-shelf-renderer,
        /* Shorts shelf of the newer layout (search results) */
        body.hide-shorts grid-shelf-view-model:has(a[href^="/shorts/"]),
        body.hide-shorts ytm-shorts-lockup-view-model,
        /* Einzelne Short-Thumbnails */
        body.hide-shorts ytd-thumbnail:has(a[href*="/shorts"]) { display: none !important; }

        /* Endscreens ausblenden */
        body.hide-endscreen .html5-endscreen,
        body.hide-endscreen .ytp-ce-element { display: none !important; }

        /* Benachrichtigungsglocke ausblenden */
        body.hide-notifications ytd-notification-topbar-button-renderer { display: none !important; }

        /* Trending/Entdecken ausblenden */
        body.hide-trending ytd-guide-entry-renderer:has(a[href="/feed/trending"]),
        body.hide-trending ytd-guide-entry-renderer:has(a[href="/feed/explore"]) { display: none !important; }

        /* ── Seitenleisten-Anpassungen ───────────────────────── */
        /* Home-Link in der Sidebar */
        body.side-hide-home ytd-guide-entry-renderer:has(a[href="/"]),
        body.side-hide-home ytd-mini-guide-entry-renderer:has(a[href="/"]) { display: none !important; }

        /* Shorts-Link in der Sidebar */
        body.side-hide-shorts ytd-guide-entry-renderer:has(a[href*="/shorts"]),
        body.side-hide-shorts ytd-guide-entry-renderer:has(a[title="Shorts"]),
        body.side-hide-shorts ytd-guide-entry-renderer:has(path[d^="m13.467 1.19"]),
        body.side-hide-shorts ytd-mini-guide-entry-renderer:has(a[href*="/shorts"]),
        body.side-hide-shorts ytd-mini-guide-entry-renderer:has(path[d^="m13.467 1.19"]) { display: none !important; }

        /* YouTube has two sidebar layouts. Older: one ytd-guide-section-renderer per
           group. Newer: ONE section holds everything and the groups are
           ytd-guide-collapsible-section-entry-renderer inside it. A whole section may
           therefore only be hidden if the Home link is not in it. */

        /* Subscriptions */
        body.side-hide-subs ytd-guide-section-renderer:not(:has(a[href="/"])):has(ytd-guide-section-title-renderer a[href="/feed/subscriptions"], #header-entry a[href="/feed/subscriptions"]),
        body.side-hide-subs ytd-guide-collapsible-section-entry-renderer:has(#header-entry a[href="/feed/subscriptions"]),
        body.side-hide-subs ytd-mini-guide-entry-renderer:has(a[href="/feed/subscriptions"]) { display: none !important; }

        /* You (library) */
        body.side-hide-you ytd-guide-entry-renderer:has(a[href="/feed/you"]),
        body.side-hide-you ytd-mini-guide-entry-renderer:has(a[href="/feed/you"]),
        body.side-hide-you ytd-guide-collapsible-section-entry-renderer:has(#header-entry a[href="/feed/you"]),
        body.side-hide-you ytd-guide-section-renderer:not(:has(a[href="/"])):has(a[href="/feed/you"]) { display: none !important; }

        /* Explore: its own section, or single entries (Movies, Music, Live, ...) */
        body.side-hide-explore ytd-guide-section-renderer:not(:has(a[href="/"], a[href="/feed/subscriptions"], a[href="/feed/you"])):has(a[href*="/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ"]),
        body.side-hide-explore ytd-guide-section-renderer:has(a[href="/"]) #items > ytd-guide-entry-renderer:has(
          a[href*="/feed/storefront"], a[href*="/feed/trending"], a[href*="/feed/explore"],
          a[href*="/gaming"], a[href*="/podcasts"], a[href*="/playables"],
          a[href*="/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ"], a[href*="/channel/UC4R8DWoMoI7CAwX8_LjQHig"],
          a[href*="/channel/UCYfdidRxbB8Qhf0Nx7ioOYw"], a[href*="/channel/UCEgdi0XIXXZ-qJOFPf4JSKw"],
          a[href*="/channel/UCtFRv9O2AHqOZjjynzrv-xg"], a[href*="/channel/UCrpQ4p1Ql_hG8rKXIKM1MOQ"]),
        body.side-hide-explore ytd-guide-entry-renderer:has(a[href="/feed/trending"]) { display: none !important; }

        /* More from YouTube */
        body.side-hide-more ytd-guide-section-renderer:not(:has(a[href="/"])):has(a[href="/premium"], a[href*="music.youtube.com"]),
        body.side-hide-more ytd-guide-collapsible-section-entry-renderer:has(#section-items a[href="/premium"], #section-items a[href*="music.youtube.com"], #section-items a[href*="youtubekids.com"]) { display: none !important; }

        /* Report history */
        body.side-hide-report ytd-guide-entry-renderer:has(a[href="/reporthistory"]),
        body.side-hide-report ytd-guide-section-renderer:not(:has(a[href="/"])):has(a[href="/reporthistory"]) { display: none !important; }

        /* Legal */
        body.side-hide-legal ytd-guide-footer-renderer,
        body.side-hide-legal #footer.ytd-guide-renderer,
        body.side-hide-legal ytd-guide-section-renderer:not(:has(a[href="/"])):has(a[href="/reporthistory"]) { display: none !important; }

        /* Full Navigation Sidebar Hide */
        body.side-hide-guide ytd-guide-renderer,
        body.side-hide-guide app-drawer#guide,
        body.side-hide-guide ytd-mini-guide-renderer,
        body.side-hide-guide #guide-spacer { display: none !important; }
        
        /* Ensure content takes full width when sidebar is hidden */
        body.side-hide-guide ytd-app[guide-persistent-and-visible] #page-manager.ytd-app,
        body.side-hide-guide ytd-app[guide-persistent-and-visible] #masthead-container.ytd-app { 
            margin-left: 0 !important; 
            padding-left: 0 !important;
        }

        /* YouTube-Logo Click Deactivation (for Home-Redirect) */
        body.yt-redirect-logo a#logo { pointer-events: none; }

        /* ════════════════════════════════════════════════════
         * 🚫 BLOCK-BUTTON NEBEN DEM KANALNAMEN
         * ════════════════════════════════════════════════════
         *
         * Dieser Button erscheint IMMER direkt neben dem Kanalnamen.
         * So ist klar, dass der KANAL blockiert wird (nicht das Video).
         *
         * WIE ÄNDERE ICH DAS AUSSEHEN?
         * - Größe:    font-size (z.B. 14px statt 12px)
         * - Abstand:  margin-left (Abstand zum Kanalnamen)
         * - Farbe:    color (Emoji-Farbe kann nicht geändert werden,
         *             aber man könnte 🚫 durch ✖ oder ❌ ersetzen)
         * ════════════════════════════════════════════════════ */
        .ytf-block-btn {
          background: none;        /* Kein Hintergrund — sieht aus wie ein Icon */
          border: none;
          cursor: pointer;
          font-size: 12px;         /* Kleine Größe, dezent neben dem Kanalnamen */
          margin-left: 4px;        /* Abstand zum Kanalnamen */
          padding: 0 2px;
          opacity: 0.5;            /* Halbtransparent — dezent aber sichtbar */
          transition: opacity 0.2s, transform 0.2s;
          vertical-align: middle;  /* Vertikal am Kanalnamen ausgerichtet */
          display: inline;         /* Inline neben dem Text */
          line-height: 1;
          flex-shrink: 0;          /* Nicht schrumpfen wenn wenig Platz */
        }

        /* Beim Hover über die Video-Karte: Button wird deutlicher sichtbar */
        ytd-rich-item-renderer:hover .ytf-block-btn,
        ytd-video-renderer:hover .ytf-block-btn,
        ytd-grid-video-renderer:hover .ytf-block-btn,
        ytd-compact-video-renderer:hover .ytf-block-btn,
        yt-lockup-view-model:hover .ytf-block-btn { opacity: 0.8; }

        /* Beim Hover direkt über den Button: Voll sichtbar + leicht vergrößert */
        .ytf-block-btn:hover { opacity: 1 !important; transform: scale(1.3); }

        /* ── YouTube-Logo Anpassung (Playbutton → Filter) ── */
        /* Verstecke das weiße Play-Dreieck im Logo */
        body.ytf-logo-icon ytd-topbar-logo-renderer #logo-icon svg g g:first-child path:nth-child(2),
        body.ytf-logo-icon #logo-icon svg g g:first-child path:nth-child(2) {
          display: none !important;
        }
      `;
      document.head.appendChild(styleEl);
    }
  }


  // ════════════════════════════════════════════════════════════
  // STEP 3: UPDATE BODY CLASSES (Main Filter Switches)
  // ════════════════════════════════════════════════════════════
  //
  // This function reads the current settings and sets/removes
  // CSS classes on the <body> element of the YouTube page.
  //
  // EXAMPLE: If hideShorts = true
  //   → body.classList.toggle('hide-shorts', true)
  //   → <body class="hide-shorts">
  //   → The CSS rule "body.hide-shorts ytd-...-shorts { display:none }" takes effect
  //
  function updateContextualUI() {
    if (!extensionEnabled) return;
    const d = settings.detoxSettings;       // Abkürzung für detoxSettings
    const s = settings.sidepanelSettings;   // Abkürzung für sidepanelSettings
    const body = document.body;

    // Prüfen ob wir uns auf einer Kanal-Seite befinden (für Kanal-spezifische Regeln)
    const currentChannel = getCurrentPageChannel();
    // Suche nach einer Kanal-Regel für den aktuell besuchten Kanal:
    const rule = settings.channelRules.find(
      r => r.handle === currentChannel.handle || r.name === currentChannel.text
    );

    // Aktive Regeln zusammenstellen:
    // Wenn es eine Kanal-Regel gibt, hat sie Vorrang über die globale Einstellung.
    // Beispiel: Global "hideShorts=false", aber für Kanal "hideShorts=true" → Shorts werden versteckt.
    const activeRules = {
      hideHomeFeed:        d.hideHomeFeed,
      hideTrending:        d.hideTrending,
      redirectHomeToSubs:  d.redirectHomeToSubs,
      hideShorts:          rule ? rule.rules.hideShorts        : d.hideShorts,
      hideComments:        rule ? rule.rules.hideComments      : d.hideComments,
      hideEndscreen:       rule ? rule.rules.hideEndscreen     : d.hideEndscreen,
      hideNotifications:   rule ? rule.rules.hideNotifications : d.hideNotifications,
      hideSidebar:         d.hideSidebar
    };

    // CSS-Klassen auf dem Body setzen/entfernen:
    // toggle(klasse, true)  → Klasse setzen
    // toggle(klasse, false) → Klasse entfernen
    // !! konvertiert Wert zu boolean (damit undefined/null → false wird)
    body.classList.toggle('hide-home-feed',      !!activeRules.hideHomeFeed);
    body.classList.toggle('hide-trending',       !!activeRules.hideTrending);
    body.classList.toggle('hide-shorts',         !!activeRules.hideShorts);
    body.classList.toggle('hide-comments',       !!activeRules.hideComments);
    body.classList.toggle('hide-endscreen',      !!activeRules.hideEndscreen);
    body.classList.toggle('hide-notifications',  !!activeRules.hideNotifications);
    body.classList.toggle('hide-sidebar',        !!activeRules.hideSidebar);

    body.classList.toggle('ytf-logo-icon',       d.logoIcon !== false);

    // Seitenleisten-Klassen (side-hide-*):
    body.classList.toggle('side-hide-home',    !!s.hideHome);
    body.classList.toggle('side-hide-shorts',  !!s.hideShorts);
    body.classList.toggle('side-hide-subs',    !!s.hideSubs);
    body.classList.toggle('side-hide-you',     !!s.hideYou);
    body.classList.toggle('side-hide-explore', !!s.hideExplore);
    body.classList.toggle('side-hide-more',    !!s.hideMoreFromYT);
    body.classList.toggle('side-hide-report',  !!s.hideReportHistory);
    body.classList.toggle('side-hide-legal',   !!s.hideLegal);
    body.classList.toggle('side-hide-guide',   !!s.hideGuide);

    handleRedirection(activeRules.redirectHomeToSubs);
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTION: Auto-expand Subscriptions
  // ════════════════════════════════════════════════════════════
  //
  // Clicks the "Show more" button in the subscriptions list
  // of the sidebar if the "autoExpandSubs" setting is active.
  //
  function autoExpandSubscriptions() {
    if (!extensionEnabled) return;
    // Only the "Show more" of the subscriptions, not one of another group:
    const expander = findSubscriptionsTitleLinks()
      .map(({ section }) => section.querySelector(SHOW_MORE_SEL))
      .find(Boolean);
    if (expander && !expander.hasAttribute('active-filter-expanded')) {
      const text = expander.innerText.toLowerCase();
      // Unterstützt mehrere Sprachen:
      if (text.includes('more') || text.includes('mehr') || text.includes('más') ||
          text.includes('plus') || text.includes('すべて表示')) {
        expander.click();
        // Merke, dass wir schon geklickt haben (damit wir nicht endlos klicken):
        expander.setAttribute('active-filter-expanded', 'true');
      }
    }
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTION: Subscription counter  →  "Subscriptions (123)"
  // ════════════════════════════════════════════════════════════
  //
  // Counts the channels in the "Subscriptions" section of the sidebar
  // and shows the number in brackets behind the section title.
  //
  // HOW IT COUNTS (language independent, no text parsing):
  //   Every subscribed channel is a sidebar entry whose link points to
  //   /@handle, /channel/UC…, /c/… or /user/…. Other entries in the same
  //   section (e.g. "All subscriptions" → /feed/channels) are ignored.
  //   Duplicate links are counted once.
  //
  // WHEN IS THE NUMBER NOT EXACT?
  //   YouTube shows only the first few channels and hides the rest behind
  //   "Show more". Verified: the hidden entries are already in the page
  //   (inside #expandable-items), so the count is exact even while the list
  //   is collapsed. As a safeguard, if a collapsible list exists but its hidden
  //   entries are NOT in the page, we cannot know the real total, so the number
  //   gets a "+" (e.g. "7+").
  //
  // SETTING: sidepanelSettings.showSubCount (default: ON, only an explicit
  // `false` turns it off).
  //
  let settingsLoaded = false;
  let subCountTimer = null;
  const SUB_COUNT_CLASS = 'ytf-sub-count';
  const CHANNEL_HREF_RE = /^\/(@|channel\/|c\/|user\/)/;

  function countChannelLinks(root, seen) {
    root.querySelectorAll('ytd-guide-entry-renderer a[href]').forEach(a => {
      let path;
      try { path = new URL(a.href).pathname; } catch (e) { return; } // a.href is always absolute
      if (CHANNEL_HREF_RE.test(path)) seen.add(path);
    });
    return seen.size;
  }

  // The sidebar group whose TITLE links to /feed/subscriptions.
  // Newest layout: ONE section holds the whole sidebar, the group is a
  //   ytd-guide-collapsible-section-entry-renderer inside it (with other channels,
  //   e.g. Music and Live, outside of the group).
  // Older layouts: the group is the whole ytd-guide-section-renderer, the title is
  //   #header-entry or a link inside ytd-guide-section-title-renderer.
  // (A plain "Subscriptions" entry in the main navigation also links to
  //  /feed/subscriptions, but it is neither of these, so it is ignored.)
  function findSubscriptionsTitleLinks() {
    const links = [];
    document.querySelectorAll('ytd-guide-section-renderer').forEach(section => {
      const link = section.querySelector(
        '#header-entry a[href="/feed/subscriptions"], ' +
        'ytd-guide-section-title-renderer a[href="/feed/subscriptions"]'
      );
      if (link) links.push({ section: link.closest('ytd-guide-collapsible-section-entry-renderer') || section, link });
    });
    return links;
  }

  // Name, handle and sidebar entry of every subscribed channel. `partial`
  // is set while YouTube has not added the entries behind "Show more" yet.
  function listSidebarChannels() {
    const channels = [];
    if (!extensionEnabled) return channels;
    findSubscriptionsTitleLinks().forEach(({ section }) => {
      const more = section.querySelector('ytd-guide-collapsible-entry-renderer');
      if (more && !more.querySelector('#expandable-items ytd-guide-entry-renderer')) channels.partial = true;
      section.querySelectorAll('ytd-guide-entry-renderer a[href]').forEach(a => {
        let path;
        try { path = new URL(a.href).pathname; } catch (e) { return; }
        if (!CHANNEL_HREF_RE.test(path)) return;
        const name = (a.getAttribute('title') || a.querySelector('.title')?.textContent || '').trim();
        const handle = path.match(/^\/(@[^/]+)/);
        const entry = a.closest('ytd-guide-entry-renderer');
        if (name) channels.push({ name, handle: handle ? handle[1] : path, entry });
      });
    });
    return channels;
  }

  function removeSubCount() {
    document.querySelectorAll('.' + SUB_COUNT_CLASS).forEach(el => el.remove());
  }

  function updateSubCount() {
    subCountTimer = null;
    if (!settingsLoaded) return;
    if (!extensionEnabled || settings.sidepanelSettings.showSubCount === false) {
      removeSubCount();
      return;
    }

    const targets = findSubscriptionsTitleLinks();
    if (targets.length === 0) return; // Sidebar not rendered (yet)

    const keep = new Set();
    targets.forEach(({ section, link }) => {
      const seen = new Set();
      const total = countChannelLinks(section, seen);

      // Hidden "Show more" entries missing from the page → number is only a lower bound.
      const collapsible = section.querySelector('ytd-guide-collapsible-entry-renderer');
      const hiddenPart  = collapsible && collapsible.querySelector('#expandable-items');
      const partial = !!collapsible && (!hiddenPart || countChannelLinks(hiddenPart, new Set()) === 0);

      if (total === 0) return; // List not loaded yet – don't show "(0)"

      let numText = String(total);
      try { numText = total.toLocaleString(document.documentElement.lang || undefined); } catch (e) { /* keep plain */ }
      const text = '(' + numText + (partial ? '+' : '') + ')';

      let badge = link.querySelector('.' + SUB_COUNT_CLASS);
      if (!badge) {
        badge = document.createElement('span');
        badge.className = SUB_COUNT_CLASS;
        // Put it right behind the title text (before the ">" chevron icon).
        // Priority list (NOT one comma selector: that would return the first match in
        // document order, which can be a <span> inside an icon in front of the title).
        const titleEl = ['yt-formatted-string.title', '#guide-section-title', 'yt-formatted-string', 'span']
          .map(sel => link.querySelector(sel)).find(el => el && !el.closest('yt-icon'));
        if (titleEl && titleEl.parentElement) titleEl.insertAdjacentElement('afterend', badge);
        else link.appendChild(badge);
      }
      if (badge.textContent !== text) badge.textContent = text; // write only on change → no observer loop
      keep.add(badge);
    });

    // Remove stale badges (e.g. left over from a re-rendered title)
    document.querySelectorAll('.' + SUB_COUNT_CLASS).forEach(el => { if (!keep.has(el)) el.remove(); });
  }

  // Debounced: the MutationObserver fires very often while YouTube renders.
  function scheduleSubCount() {
    if (subCountTimer) return;
    subCountTimer = setTimeout(() => {
      primeSubscriptionList();
      updateSubCount();
    }, 300);
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTIONS: Keep "Show more" (subscriptions) on the page
  // ════════════════════════════════════════════════════════════
  //
  // YouTube adds the hidden channels to the page only when "Show more" is used
  // for the first time, and that click sometimes opens /feed/channels instead.
  //
  // 1. primeSubscriptionList() opens the list once and closes it again in the
  //    same moment, so nothing visibly changes. Afterwards "Show more" only has
  //    to unfold channels that are already there, and the counter is exact.
  // 2. Click guard: right after a click on "Show more" the page may not
  //    navigate away.
  //
  const SHOW_MORE_SEL = 'ytd-guide-collapsible-entry-renderer #expander-item';
  const SHOW_MORE_GUARD_MS = 1500;
  let showMoreClickedAt = 0;
  let primingNow = false;

  function primeSubscriptionList() {
    if (!settingsLoaded || !extensionEnabled) return;
    if (settings.sidepanelSettings.autoExpandSubs) return; // the list gets opened anyway

    findSubscriptionsTitleLinks().forEach(({ section }) => {
      const list      = section.querySelector('ytd-guide-collapsible-entry-renderer');
      const expander  = list && list.querySelector('#expander-item');
      const collapser = list && list.querySelector('#collapser-item');
      if (!expander || !collapser) return;

      if (list.querySelector('#expandable-items ytd-guide-entry-renderer')) {
        delete list.dataset.ytfPrimeTries; // done; allow it again if YouTube rebuilds the list
        return;
      }

      // At most 3 attempts, 2 seconds apart (YouTube may not be ready yet):
      const tries = Number(list.dataset.ytfPrimeTries || 0);
      if (tries >= 3 || Date.now() - Number(list.dataset.ytfPrimeAt || 0) < 2000) return;
      list.dataset.ytfPrimeTries = String(tries + 1);
      list.dataset.ytfPrimeAt = String(Date.now());

      keepFocus(list, document.activeElement);
      primingNow = true;
      try {
        expander.click();
        collapser.click();
      } finally {
        primingNow = false;
      }
    });
  }

  // YouTube moves the keyboard focus into the list a moment after it was closed
  // (visible as a frame around "Show more"). Give the focus back, unless the
  // user has started clicking or typing in the meantime.
  function keepFocus(list, focusedBefore) {
    function stop() {
      list.removeEventListener('focusin', giveBack, true);
      window.removeEventListener('pointerdown', stop, true);
      window.removeEventListener('keydown', stop, true);
    }
    function giveBack(e) {
      stop();
      e.target.blur();
      if (focusedBefore && focusedBefore !== document.body && focusedBefore.isConnected) {
        focusedBefore.focus({ preventScroll: true });
      }
    }
    list.addEventListener('focusin', giveBack, true);
    window.addEventListener('pointerdown', stop, true);
    window.addEventListener('keydown', stop, true);
    setTimeout(stop, 5000);
  }

  function isSubscriptionsShowMore(node) {
    const expander = node && node.closest && node.closest(SHOW_MORE_SEL);
    if (!expander) return false;
    return findSubscriptionsTitleLinks().some(target => target.section.contains(expander));
  }

  // Remember whether the last real click was on "Show more":
  window.addEventListener('click', e => {
    if (!e.isTrusted) return;
    const onShowMore = extensionEnabled && isSubscriptionsShowMore(e.composedPath()[0]);
    showMoreClickedAt = onShowMore ? Date.now() : 0;
  }, true);

  function showMoreGuardActive() {
    return primingNow || Date.now() - showMoreClickedAt < SHOW_MORE_GUARD_MS;
  }

  // YouTube's in-page navigation starts with this event:
  window.addEventListener('yt-navigate', e => {
    if (showMoreGuardActive()) e.stopImmediatePropagation();
  }, true);

  // Plain link or address change (Navigation API of Chrome and Edge):
  if (window.navigation) {
    window.navigation.addEventListener('navigate', e => {
      if (showMoreGuardActive() && e.cancelable &&
          new URL(e.destination.url).pathname === '/feed/channels') {
        e.preventDefault();
      }
    });
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTION: Restart a feed that stops loading
  // ════════════════════════════════════════════════════════════
  //
  // YouTube loads the next videos when the placeholder at the end of a feed
  // (ytd-continuation-item-renderer) comes into view. If videos are hidden and
  // the placeholder simply stays in view, YouTube does not notice, and only
  // grey boxes remain. Moving it out of view for a moment makes it "arrive"
  // again, and YouTube loads the next videos.
  //
  const FEED_STUCK_MS    = 2500;  // in view this long without a change = stuck
  const FEED_MAX_WAIT_MS = 10000; // longest pause between two attempts
  const FEED_MAX_NUDGES  = 15;    // then give up (end of feed or YouTube error)
  const FEED_MAX_DRY     = 20;    // loads in a row without a visible video, then stop
  let feedWatch = new WeakMap();
  let dryFeeds  = new WeakMap();  // per video list: visible cards and loads since

  function nudgeStuckFeed() {
    if (!extensionEnabled || document.visibilityState !== 'visible') return;

    document.querySelectorAll('ytd-browse:not([hidden]) ytd-continuation-item-renderer').forEach(el => {
      if (el.style.transform) return; // being moved right now

      const box = el.getBoundingClientRect();
      if (box.height === 0 || box.top >= window.innerHeight || box.bottom <= 0) {
        feedWatch.delete(el);
        return;
      }

      // The number of neighbours changes when videos arrive or are removed.
      const neighbours = el.parentElement ? el.parentElement.childElementCount : 0;
      const state = feedWatch.get(el);
      if (!state || state.neighbours !== neighbours) {
        feedWatch.set(el, { neighbours, nudges: 0, since: Date.now() });
        return;
      }

      const pause = Math.min(FEED_STUCK_MS * (state.nudges + 1), FEED_MAX_WAIT_MS);
      if (state.nudges >= FEED_MAX_NUDGES || Date.now() - state.since < pause) return;

      // With almost everything watched or not selected, YouTube would otherwise
      // load years of videos. Scrolling still loads more.
      const list = el.parentElement;
      const dry = dryFeeds.get(list) || { shown: -1, loads: 0 };
      const shown = list.querySelectorAll(':scope > :not([hidden]):not(ytd-continuation-item-renderer)').length;
      if (shown > dry.shown) { dry.shown = shown; dry.loads = 0; }
      dryFeeds.set(list, dry);
      if (dry.loads >= FEED_MAX_DRY) return;
      dry.loads++;
      state.nudges++;
      state.since = Date.now();
      moveOutAndBack(el);
    });
  }

  // Moves the placeholder out of view and brings it back as soon as the browser
  // has noticed. A fixed short pause is not enough when the window draws slowly.
  function moveOutAndBack(el) {
    let timer = setTimeout(back, 3000); // in any case
    const watcher = new IntersectionObserver(entries => {
      if (entries.some(entry => !entry.isIntersecting)) {
        clearTimeout(timer);
        timer = setTimeout(back, 150);
      }
    });
    function back() {
      clearTimeout(timer);
      watcher.disconnect();
      el.style.transform = '';
    }
    el.style.transform = 'translateY(300vh)';
    watcher.observe(el);
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTION: Determine the current channel of the page
  // ════════════════════════════════════════════════════════════
  //
  // This function identifies which channel page we are currently on.
  // Used for:
  // 1. Channel-specific rules in updateContextualUI()
  // 2. The "Block Channel" button on channel pages
  //
  // RETURNS: { text: "Channel-Name", handle: "@ChannelHandle" }
  //
  function getCurrentPageChannel() {
    // Strategy 1: Read channel name from the header of the channel page
    const headerName =
      document.querySelector('#channel-header #channel-name #text') ||
      document.querySelector('#inner-header-container #channel-name #text');

    // Strategie 2: Handle (@KanalName) aus der URL lesen
    const path = window.location.pathname;
    const handleMatch = path.match(/@([^/?#]+)/);

    // Strategie 3: Kanal-Name vom Video-Upload-Link (auf Video-Seiten)
    const authorLink =
      document.querySelector('ytd-watch-metadata ytd-channel-name a') ||
      document.querySelector('#owner ytd-channel-name a');

    let text   = headerName ? headerName.textContent.trim() : '';
    let handle = handleMatch ? '@' + handleMatch[1] : '';

    if (authorLink) {
      text = text || authorLink.textContent.trim();
      const href   = authorLink.getAttribute('href') || '';   // can be a name without link
      const hMatch = href.match(/@([^/?#]+)/);
      handle = handle || (hMatch ? '@' + hMatch[1] : href);
    }

    return { text, handle };
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTION: Customize YouTube Logo (Play → Filter)
  // ════════════════════════════════════════════════════════════
  //
  // Replaces the white play triangle in the YouTube logo with a 
  // funnel symbol (filter) to strengthen the extension's branding.
  //
  function replaceLogoIcon() {
    // Runs on every change of the page: look for the logo only while it lacks the funnel.
    if (!extensionEnabled || !settingsLoaded) return;
    if (settings.detoxSettings.logoIcon === false) {
      document.querySelectorAll('.ytf-filter-logo-path').forEach(el => el.remove());
      return;
    }
    if (document.getElementsByClassName('ytf-filter-logo-path').length) return;
    // Find the container that holds the paths for the red box and the triangle:
    const logoIconGroup = document.querySelector(
      'ytd-topbar-logo-renderer #logo-icon svg g g:first-child, #logo-icon svg g g:first-child'
    );

    if (logoIconGroup && !logoIconGroup.querySelector('.ytf-filter-logo-path')) {
      const paths = logoIconGroup.querySelectorAll('path');
      // The triangle is usually the second path in the first group element
      if (paths.length >= 2) {
        // The triangle is already hidden via CSS (initBaseStyles).
        // We add our filter icon (funnel) here:
        const filterPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        // Path for a funnel icon (filter), adjusted to the YouTube logo size:
        filterPath.setAttribute('d', 'M9 7.5h10.5l-4.2 4.8v4.2l-2.1 2.1v-6.3l-4.2-4.8z');
        filterPath.setAttribute('fill', '#FFFFFF');
        filterPath.setAttribute('class', 'ytf-filter-logo-path');
        logoIconGroup.appendChild(filterPath);
      }
    }
  }


  // ════════════════════════════════════════════════════════════
  // HELPER FUNCTION: Home Page Redirection (Home → Subscriptions)
  // ════════════════════════════════════════════════════════════
  //
  // If "Redirect Home to Subs" is active, the user is automatically
  // redirected from youtube.com to youtube.com/feed/subscriptions.
  //
  function handleRedirection(enabled) {
    if (!enabled) return;
    const isHome = window.location.pathname === '/' || window.location.pathname === '/index.html';
    if (isHome) window.location.replace('/feed/subscriptions');

    // Intercept YouTube logo click (prevents going back to the home page):
    const logo = document.querySelector('a#logo');
    if (logo && !logo.dataset.intercepted) {
      logo.addEventListener('click', (e) => {
        if (settings.detoxSettings.redirectHomeToSubs) {
          e.preventDefault();
          window.location.href = '/feed/subscriptions';
        }
      });
      logo.dataset.intercepted = 'true'; // Note that we already have a listener
    }
  }


  // ════════════════════════════════════════════════════════════
  // FILTER LOGIC: Helper Functions
  // ════════════════════════════════════════════════════════════

  /**
   * Converts a time string (e.g., "1:23:45" or "5:30") into seconds.
   * Used to apply min/max duration filters.
   * Returns null if the string doesn't have a valid format.
   *
   * EXAMPLES:
   *   "1:30"    → 90 seconds
   *   "1:00:00" → 3600 seconds
   *   "abc"     → null
   */
  function parseDuration(timeStr) {
    if (!timeStr) return null;
    const parts = timeStr.trim().split(':').map(p => parseInt(p, 10));
    if (parts.some(isNaN)) return null;
    let s = 0;
    if      (parts.length === 3) s = parts[0] * 3600 + parts[1] * 60 + parts[2];
    else if (parts.length === 2) s = parts[0] * 60 + parts[1];
    else if (parts.length === 1) s = parts[0];
    return s;
  }

  /**
   * Reads the timestamp text (e.g., "5:30") from a video card element.
   * The timestamp is displayed as a badge on the thumbnail.
   *
   * NOTE: YouTube uses different elements for the badge.
   * We try both.
   */
  function getDurationText(videoNode) {
    // Search for the time badge:
    const badge = videoNode.querySelector(
      'ytd-thumbnail-overlay-time-status-renderer, yt-thumbnail-badge-view-model, .yt-core-attributed-string--link-inherit-color'
    );
    if (badge) {
      // Also look for Aria-Label which often contains "1 minute, 30 seconds"
      const aria = badge.getAttribute('aria-label');
      if (aria && aria.includes(':')) return aria.trim();

      const textEl = badge.querySelector('div, span, #text, label');
      if (textEl) {
        const text = textEl.innerText.trim();
        if (text.includes(':')) return text;
      }
    }
    // Fallback for new view models: search for any text containing ":"
    const timeSpan = videoNode.querySelector('span[class*="time-status"], span[class*="badge"]');
    if (timeSpan && timeSpan.innerText.includes(':')) return timeSpan.innerText.trim();

    return null; 
  }

  /**
   * Checks if a video is a YouTube Short.
   * Uses 3 different detection methods for robustness.
   *
   * SHORTS are:
   * - Very short videos (< 60 seconds)
   * - With /shorts/ in the URL
   * - With a special "SHORTS" badge
   */
  function isShort(videoNode) {
    // Method 1: URL contains "/shorts/"
    const link = videoNode.querySelector('a[href*="/shorts/"]');
    if (link) return true;

    // Method 2: The overlay badge has the type "SHORTS"
    const overlay = videoNode.querySelector(
      'ytd-thumbnail-overlay-time-status-renderer[overlay-style="SHORTS"]'
    );
    if (overlay) return true;

    // Method 3: The shorts logo (SVG path) is present
    if (videoNode.querySelector('path[d^="m13.467 1.19"]')) return true;

    return false; // No shorts characteristic found
  }

  /**
   * Normalizes text for comparisons.
   * Important for Turkish: "I" (upper) → "ı" (lower without dot), not "i"
   *
   * EXAMPLES:
   *   "MrBeast"  → "mrbeast"
   *   "@CoolCat" → "@coolcat"
   *   "%40Kanal" → "@kanal"  (URL-decoding)
   */
  function normalizeText(text) {
    if (!text) return '';
    try {
      // First, resolve URL encoding (%40 → @, %C3%96 → Ö, etc.):
      const decoded = decodeURIComponent(text.toString());
      // Then lower case with Turkish locale (for dotless-i support):
      return decoded.toLocaleLowerCase('tr-TR').trim();
    } catch (e) {
      // If decodeURIComponent fails (invalid encoding):
      return text.toString().toLocaleLowerCase('tr-TR').trim();
    }
  }

  /**
   * Reads the title of a video from a video card element.
   * Supports both old and new YouTube layouts.
   */
  function getVideoTitle(videoNode) {
    // Try various selectors (YouTube occasionally changes these):
    const titleEl = videoNode.querySelector(
      'a#video-title, a#video-title-link, #video-title-link, #video-title, .yt-lockup-metadata-view-model__title, a.ytLockupMetadataViewModelTitle, a.shortsLockupViewModelHostOutsideMetadataEndpoint'
    );
    if (!titleEl) return '';

    // The "title" attribute usually contains the cleanest text:
    let attrTitle = titleEl.getAttribute('title');

    // Fallback: Sometimes the title is in the parent <h3> element:
    if (!attrTitle) {
      const h3 = titleEl.closest('h3');
      if (h3) attrTitle = h3.getAttribute('title');
    }

    if (attrTitle) return attrTitle.trim();

    // Last fallback: Directly read the text content:
    return (titleEl.innerText || titleEl.textContent || '').replace(/\s\s+/g, ' ').trim();
  }

  /**
   * Reads the channel name and the handle (@...) from a video card element.
   *
   * YouTube has 4 different layouts. We try all 4 strategies:
   * - A: Classic layout with ytd-channel-name
   * - B: New "lockup" layout (yt-content-metadata-view-model)
   * - C: Fallback via channel links (/@handle)
   * - D: yt-formatted-string fallback
   *
   * RETURNS: { text: "Channel-Name", handle: "@handle", elFound: DOM-element }
   */
  function getChannelInfo(videoNode) {
    let text = '', handle = '', elFound = null;

    // ── Strategy A: Classic ytd-layout ─────────────────
    // Searches for an "a" link within ytd-channel-name or #channel-name:
    const classicLink = videoNode.querySelector(
      'ytd-channel-name a, #channel-name a, #byline-container a[href*="/@"], #byline-container a[href*="/channel/"]'
    );
    if (classicLink && classicLink.textContent.trim()) {
      text   = classicLink.textContent.trim();
      let href = classicLink.getAttribute('href');
      // Videos by several channels ("A and 2 more") show the names without a
      // link. The channel picture still leads to the first of them: use it.
      const isShared = !href;
      if (isShared) {
        href = videoNode.querySelector('a#channel-thumbnail[href]')?.getAttribute('href') || '';
      }
      const m    = href.match(/@([^/?#]+)/);
      handle = m ? '@' + m[1] : href;
      // "A and 2 more" is not a channel name, so show and store the handle instead.
      if (isShared && m) text = handle;
      elFound = classicLink;
    }

    // ── Strategie B: Neues "lockup" Layout ──────────────────
    const lockupMeta = videoNode.querySelector('yt-lockup-metadata-view-model');
    if (lockupMeta) {
        const contentMeta = lockupMeta.querySelector('yt-content-metadata-view-model');
        if (contentMeta) {
            const spans = contentMeta.querySelectorAll('span, a');
            for (const sp of spans) {
                const t = sp.textContent.trim();
                if (!t || t === '|' || t === '•' || t === '·') continue;
                if (/^\d[\d.,\s]*(Mio|Tsd|K|M|B|Aufrufe|views|vues|visualizaciones)/i.test(t)) continue;
                if (/^vor\s/i.test(t) || /\bago$/i.test(t)) continue;
                if (/^[\d.,\s]+$/.test(t)) continue;

                text = t;
                elFound = sp;
                break;
            }
        }
    }

    if (!text) {
      // Suche Metadaten-Spans im lockup-spezifischen Layout:
      // Der erste span mit sinnvollem Text ist der Kanalname.
      // Versuche erst die spezifische Row-Klasse, dann den ganzen Container:
      const metaEl =
        videoNode.querySelector('yt-content-metadata-view-model .yt-content-metadata-view-model__metadata-row') ||
        videoNode.querySelector('yt-content-metadata-view-model');
      if (metaEl) {
        // ALLE spans im Metadaten-Bereich durchgehen und den Kanalnamen finden.
        //
        // WICHTIG: CSS [class*="metadata"] ist CASE-SENSITIVE!
        // YouTube nutzt "ytContentMetadataViewModelMetadataText" (großes M),
        // daher matcht [class*="metadata"] NICHT. Wir nehmen stattdessen
        // einfach alle spans und filtern nach Text-Inhalt.
        //
        // Der ERSTE span mit sinnvollem Text (nicht Aufrufe, nicht Datum) = Kanalname.
        //
        const spans = metaEl.querySelectorAll('span');
        for (const sp of spans) {
          const t = sp.textContent.trim();
          // Überspringen wenn:
          // - leer
          // - nur Trenner (|, •, ·)
          // - Zahl mit Punkt/Komma (z.B. "62.188 Aufrufe" oder "3,9 Mio.")
          // - "vor X" Zeitangaben (z.B. "vor 2 Jahren", "vor 3 Tagen")
          // - "ago" Zeitangaben (Englisch: "2 years ago")
          // - rein numerisch
          if (!t) continue;
          if (t === '|' || t === '•' || t === '·') continue;
          if (/^\d[\d.,\s]*(Mio|Tsd|K|M|B|Aufrufe|views|vues|visualizaciones)/i.test(t)) continue;
          if (/^vor\s/i.test(t) || /\bago$/i.test(t)) continue;
          if (/^[\d.,\s]+$/.test(t)) continue;

          text    = t;
          elFound = sp;

          // Handle aus einem beliebigen Channel-Link im Karten-Element:
          const anyChannelLink = videoNode.querySelector('a[href*="/@"]');
          if (anyChannelLink) {
            const m = anyChannelLink.getAttribute('href').match(/@([^/?#]+)/);
            if (m) handle = '@' + m[1];
          }
          // Wenn kein Link mit @ gefunden, auch /channel/ oder /c/ probieren:
          if (!handle) {
            const anyLink = videoNode.querySelector('a[href*="/channel/"], a[href*="/c/"]');
            if (anyLink) handle = anyLink.getAttribute('href');
          }
          break;
        }
      }
    }

    // ── Strategie C: Fallback über alle Channel-Links ────────
    // Sucht nach allen Links die auf Kanäle zeigen (@, /channel/, /c/):
    if (!text) {
      const links = Array.from(videoNode.querySelectorAll(
        'a[href*="/@"], a[href*="/channel/"], a[href*="/c/"]'
      ));
      for (const link of links) {
        // Avatar-Links und Bild-Links überspringen:
        if (link.id === 'avatar-link') continue;
        if (link.querySelector('img')) continue;
        // Titel-Links überspringen:
        if (link.closest('h3, h4, [id="video-title"]')) continue;
        const t = link.textContent.trim();
        if (!t) continue;
        text = t;
        const href = link.getAttribute('href');
        const m    = href.match(/@([^/?#]+)/);
        handle  = m ? '@' + m[1] : href;
        elFound = link;
        break;
      }
    }

    // ── Strategie D: yt-formatted-string Fallback ────────────
    // Wird auf der Video-Watch-Seite in der Sidebar genutzt:
    if (!text) {
      const fmtStr = videoNode.querySelector(
        'ytd-channel-name yt-formatted-string, #channel-name yt-formatted-string'
      );
      if (fmtStr && fmtStr.textContent.trim()) {
        text    = fmtStr.textContent.trim();
        elFound = fmtStr;
        const anyLink = videoNode.querySelector('a[href*="/@"]');
        if (anyLink) {
          const m = anyLink.getAttribute('href').match(/@([^/?#]+)/);
          if (m) handle = '@' + m[1];
        }
      }
    }

    return { text, handle, elFound };
  }


  // Identifies what a card shows right now ('' if it has no video link). YouTube
  // reuses card elements for other videos, e.g. on a new search.
  function getCardKey(videoNode, chanName, chanHandle) {
    const link = videoNode.querySelector('a[href^="/watch"], a[href^="/shorts/"]')?.getAttribute('href');
    return link ? `${link} ${chanHandle || chanName}` : '';
  }


  // ════════════════════════════════════════════════════════════
  // 🚫 INSERT BLOCK BUTTON NEXT TO CHANNEL NAME
  // ════════════════════════════════════════════════════════════
  //
  // The 🚫 button appears ALWAYS directly next to the channel name.
  // This makes it clear: "I am blocking this CHANNEL" (not the video).
  //
  // This function uses the `elFound` element from getChannelInfo(),
  // which is the DOM element containing the channel name.
  // The button is inserted directly next to it (insertAdjacentElement).
  //
  function injectBlockButton(videoNode, chanName, chanHandle, chanElement) {
    // Guard: No channel name known? → cancel (will be retried in the next interval)
    if (!chanHandle && !chanName) return;

    // ── Find the channel element (where the button will be inserted) ────
    let targetEl = chanElement;

    if (!targetEl) {
      // Strategy 1: Classic layout — ytd-channel-name contains the link
      targetEl = videoNode.querySelector('ytd-channel-name yt-formatted-string#text');
    }
    if (!targetEl) {
      // Strategy 2: Classic layout — link inside ytd-channel-name
      targetEl = videoNode.querySelector('ytd-channel-name a');
    }
    if (!targetEl) {
      // Strategy 3: New lockup layout — first span in the metadata
      const metaEl =
        videoNode.querySelector('yt-content-metadata-view-model .yt-content-metadata-view-model__metadata-row') ||
        videoNode.querySelector('yt-content-metadata-view-model');
      if (metaEl) {
        const spans = metaEl.querySelectorAll('span');
        for (const sp of spans) {
          const t = sp.textContent.trim();
          if (!t || t === '|' || t === '•' || t === '·') continue;
          if (/^\d[\d.,\s]*(Mio|Tsd|K|M|B|Aufrufe|views)/i.test(t)) continue;
          if (/^vor\s/i.test(t) || /\bago$/i.test(t)) continue;
          if (/^[\d.,\s]+$/.test(t)) continue;
          targetEl = sp;
          break;
        }
      }
    }
    if (!targetEl) {
      // Strategy 4: General fallback — any channel name link
      targetEl = videoNode.querySelector('#channel-name a, #byline-container a');
    }

    // No channel name element found → cancel
    if (!targetEl) return;

    // ── Insert the button(s) ────────────────────────────
    const addAfter = el => {
      if (el && !el.parentElement.querySelector(':scope > .ytf-block-btn')) {
        el.insertAdjacentElement('afterend', createBlockButton(videoNode));
      }
    };
    if (!videoNode.querySelector('.ytf-block-btn')) addAfter(targetEl);
    // Search results hold the channel name in several places and show only one of
    // them, depending on the page layout (a link, or a plain text for videos by
    // several channels). Each place gets its own button.
    if (videoNode.matches('ytd-video-renderer')) {
      videoNode.querySelectorAll('ytd-channel-name a, #attributed-channel-name > yt-text-view-model').forEach(addAfter);
    }

    // YouTube reuses cards for other videos: keep the tooltip up to date.
    const title = `Block "${chanName || chanHandle}" — Hide all videos from this channel`;
    videoNode.querySelectorAll('.ytf-block-btn').forEach(btn => { btn.title = title; });
  }

  function createBlockButton(videoNode) {
    const btn = document.createElement('button');
    btn.className = 'ytf-block-btn';
    btn.textContent = '🚫';

    // Click-Handler: Kanal blockieren
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();

      // Read the card now: it may show another video than when the button was added.
      const { text: chanName, handle: chanHandle } = getChannelInfo(videoNode);
      if (!chanName && !chanHandle) return;
      const handle = chanHandle || chanName;
      const name   = chanName   || chanHandle;

      YTFStore.load(['blockedChannels'], (data) => {
        const list = (data.blockedChannels || []).map(b =>
          typeof b === 'string' ? { handle: b, name: b } : b
        );
        const normNew = normalizeText(handle);

        if (!list.some(b =>
          normalizeText(b.handle) === normNew || normalizeText(b.name) === normNew
        )) {
          list.push({ handle, name, addedAt: Date.now() });
          settings.blockedChannels = list;
          YTFStore.save({ blockedChannels: list }, () => {
            videoNode.style.display = 'none';
            videoNode.dataset.filtered = 'true_blocked';
            videoNode.dataset.ytfVideo = getCardKey(videoNode, chanName, chanHandle);
          });
        }
      });
    });
    return btn;
  }


  // ════════════════════════════════════════════════════════════
  // CORE FUNCTION: Process a single video
  // ════════════════════════════════════════════════════════════
  //
  // This function is called for EVERY video card on the page.
  // It decides whether a video should be visible or hidden.
  //
  // RULE ORDER (highest to lowest priority):
  //   RULE 0 → Blocked channels (always hidden, NO exceptions)
  //   RULE 1 → Channel title keywords (show/hide based on title)
  //   RULE 2 → Global shorts setting
  //   RULE 3 → Channel-specific rules (duration, shorts)
  //
  function processVideo(videoNode) {
    if (!extensionEnabled) return;
    if (!videoNode) return;

    // Read channel information from the video card:
    const { text: chanName, handle: chanHandle, elFound: chanElement } = getChannelInfo(videoNode);

    // Guard: Already blocked → do not process again, as long as the card still
    // shows the same video. A reused card is checked afresh.
    const cardKey = getCardKey(videoNode, chanName, chanHandle);
    if (videoNode.dataset.filtered === 'true_blocked') {
      if (!cardKey || videoNode.dataset.ytfVideo === cardKey) return;
      delete videoNode.dataset.nativelyHidden;
    }

    // Video information:
    const isAVideoShort  = isShort(videoNode);

    // Normalized versions for comparisons:
    const normChanHandle = normalizeText(chanHandle);
    const normChanName   = normalizeText(chanName);

    // Passende Kanal-Regel suchen (wenn vorhanden):
    const rule = settings.channelRules.find(r =>
      normalizeText(r.handle) === normChanHandle ||
      normalizeText(r.name)   === normChanName
    );
    // Only channel rules ask for the length, and reading it makes the browser
    // lay the page out: not for hundreds of cards without a rule.
    const duration = rule ? parseDuration(getDurationText(videoNode)) : null;

    let shouldHide  = false; // Soll das Video versteckt werden?
    let forcedShow  = false; // Soll das Video IMMER gezeigt werden (überschreibt shouldHide)?

    // ── REGEL 0: Blockierte Kanäle ──────────────────────────
    // Wenn der Kanal blockiert ist → immer verstecken, keine Ausnahmen.
    //
    // HINWEIS: Wir vergleichen mit normalizeText() damit Großschreibung und
    // türkische Zeichen keine Rolle spielen.
    //
    const isBlocked = (settings.blockedChannels || []).some(b => {
      const bHandle = normalizeText(typeof b === 'string' ? b : b.handle);
      const bName   = normalizeText(typeof b === 'string' ? b : (b.name || b.handle));
      return (normChanHandle && bHandle && normChanHandle === bHandle) ||
             (normChanName   && bName   && normChanName   === bName);
    });

    // Subscribed channels get no block button: the user follows them on purpose.
    // The Subscriptions page holds no others.
    const isFollowed = !!videoNode.closest('ytd-browse[page-subtype="subscriptions"]') ||
      YTFPicker.isSubscribed(chanName, chanHandle);

    if (isBlocked) {
      shouldHide = true;
    } else if (isFollowed || settings.detoxSettings.blockButtons === false) {
      videoNode.querySelectorAll('.ytf-block-btn').forEach(btn => btn.remove());
    } else {
      // Block-Button einbinden (nur wenn noch nicht blockiert):
      // chanElement = das DOM-Element mit dem Kanalnamen (für die Platzierung)
      injectBlockButton(videoNode, chanName, chanHandle, chanElement);
    }

    // ── REGEL 1: Titel-Keywords (Kanal-spezifisch) ──────────
    // Wenn diese Video-Karte zu einem Kanal mit Keyword-Regeln gehört:
    //
    // BEISPIEL: Kanal "MrBeast" hat Regel:
    //   keywords = "challenge,reaction", mode = "hide", matchType = "contains"
    //   → Versteckt alle MrBeast-Videos die "challenge" oder "reaction" im Titel haben
    //
    if (rule && rule.rules.titleKeywords) {
      const title    = normalizeText(getVideoTitle(videoNode));
      const keywords = rule.rules.titleKeywords
        .split(',')
        .map(k => normalizeText(k.trim()))
        .filter(k => k); // Leere Strings entfernen
      const matchType = rule.rules.titleMatchType || 'contains';

      const hasMatch = keywords.some(k => {
        if (matchType === 'starts') return title.startsWith(k); // Titel beginnt mit Keyword
        if (matchType === 'ends')   return title.endsWith(k);   // Titel endet mit Keyword
        if (matchType === 'exact')  return title === k;         // Titel ist exakt das Keyword
        return title.includes(k);                               // Standard: Keyword im Titel enthalten
      });

      if (rule.rules.titleMode === 'show') {
        // Modus "Nur zeigen wenn Match":
        if (keywords.length > 0 && !hasMatch) shouldHide = true; // Kein Match → verstecken
        else if (hasMatch) forcedShow = true;                     // Match → IMMER zeigen
      } else {
        // Modus "Verstecken wenn Match" (Standard):
        if (hasMatch) shouldHide = true;
      }
    }

    if (!forcedShow) {
      // ── REGEL 2: Globale Shorts-Einstellung ───────────────
      if (settings.detoxSettings.hideShorts && isAVideoShort) shouldHide = true;

      // ── REGEL 3: Kanal-spezifische Regeln ─────────────────
      if (rule) {
        // Shorts für diesen Kanal verstecken:
        if (rule.rules.hideShorts && (isAVideoShort || (duration !== null && duration < 60))) {
          shouldHide = true;
        }
        // Minimum-Dauer: Videos die kürzer sind → verstecken
        if (rule.rules.minDuration && duration !== null && duration < rule.rules.minDuration) {
          shouldHide = true;
        }
        // Maximum-Dauer: Videos die länger sind → verstecken
        if (rule.rules.maxDuration && duration !== null && duration > rule.rules.maxDuration) {
          shouldHide = true;
        }
      }
    }

    // ── Ergebnis anwenden ─────────────────────────────────────
    const ruleHidden = shouldHide && !forcedShow;
    // Watched videos and the channel picker only hide here: they never click
    // YouTube's own "Hide" (see "Sync Hide with YouTube").
    const isWatched = YTFWatched.check(videoNode);
    const notPicked = YTFPicker.hides(chanName, chanHandle);
    videoNode.toggleAttribute('data-ytf-title-moot', isWatched || notPicked);

    if (ruleHidden || isWatched || notPicked) {
      videoNode.style.display = 'none';
      videoNode.setAttribute('hidden', 'true');
      videoNode.dataset.filtered = 'true_blocked';
      videoNode.dataset.ytfVideo = cardKey;

      // NEW: Trigger YouTube's internal hide function if enabled (using a queue)
      if (ruleHidden && settings.detoxSettings.syncNativeHide && !videoNode.dataset.nativelyHidden) {
          addToNativeHideQueue(videoNode, isBlocked);
      }
    } else {
      videoNode.style.display = '';
      videoNode.removeAttribute('hidden');
      videoNode.dataset.filtered = 'true';
      YTFWatched.addButton(videoNode);
    }
  }

  // Settings, lists or the page changed: judge every card again, in one go so
  // that nothing flashes.
  function refilter() {
    document.querySelectorAll('[data-filtered]').forEach(el => {
      // A hidden card that lost its video (YouTube's "Video removed" notice)
      // has nothing left to judge: it stays hidden.
      if (el.dataset.filtered === 'true_blocked' && !getCardKey(el)) return;
      el.style.display = '';
      el.removeAttribute('hidden');
      delete el.dataset.filtered;
    });
    feedWatch = new WeakMap();
    dryFeeds = new WeakMap();
    filterAll();
  }

  // Hides or brings back videos without moving the page under the reader. A
  // page that gets shorter would pull the reader up, and the browser's scroll
  // anchoring can follow a card that moves: hold the height and the position.
  function keepPosition(change) {
    const root = document.documentElement;
    const x = window.scrollX, y = window.scrollY;
    root.style.minHeight = `${y + window.innerHeight}px`;
    root.style.overflowAnchor = 'none';
    change();
    window.scrollTo(x, y);
    requestAnimationFrame(() => {
      window.scrollTo(x, y);
      root.style.overflowAnchor = '';
    });
  }

  // The held height goes away as the reader scrolls up.
  window.addEventListener('scroll', () => {
    const root = document.documentElement;
    const held = parseFloat(root.style.minHeight);
    if (held) root.style.minHeight = `${Math.min(held, window.scrollY + window.innerHeight)}px`;
  }, { passive: true });


  // ════════════════════════════════════════════════════════════
  // ALLE VIDEOS FILTERN
  // ════════════════════════════════════════════════════════════
  //
  // Diese Funktion sucht ALLE Video-Karten auf der aktuellen Seite
  // und ruft für jede processVideo() auf.
  //
  // WELCHE ELEMENTE WERDEN GEFILTERT?
  // - ytd-rich-item-renderer        → Startseite (großes Grid)
  // - ytd-video-renderer            → Suchergebnisse
  // - ytd-grid-video-renderer       → Kanal-Seite (Grid-Ansicht)
  // - ytd-compact-video-renderer    → Empfehlungen (Sidebar rechts beim Video)
  // - yt-lockup-view-model          → Neues Layout (Home, Search)
  // - ytd-rich-grid-media           → Variante des Rich-Grid-Layouts
  // - ytd-reel-item-renderer        → Shorts im Feed
  //
  // WIE FÜGE ICH EINEN NEUEN VIDEO-TYP HINZU?
  // Füge den selector-String in das Array ein.
  // Den richtigen Selektor findest du mit DevTools: Rechtsklick → Inspizieren
  //
  function filterAll() {
    if (!extensionEnabled) return;
    const videoSelectors = [
      'ytd-rich-item-renderer',      // Startseite
      'ytd-video-renderer',          // Suchergebnisse
      'ytd-grid-video-renderer',     // Kanal-Seite
      'ytd-compact-video-renderer',  // Empfehlungsliste beim Video ← wichtig für deine Anfrage!
      'yt-lockup-view-model',        // Neues YouTube-Layout
      'ytd-rich-grid-media',
      'ytd-reel-item-renderer',      // Shorts-Zeilen
      'ytm-shorts-lockup-view-model' // Shorts shelves of the newer layout
    ];
    document.querySelectorAll(videoSelectors.join(',')).forEach(processVideo);
  }


  // ════════════════════════════════════════════════════════════
  // DOM OBSERVER: Automatically filter new videos
  // ════════════════════════════════════════════════════════════
  //
  // YouTube loads videos dynamically (infinite scroll, navigation).
  // A MutationObserver monitors the page for new elements.
  // When a new video element is added → call processVideo().
  //
  const observer = new MutationObserver((mutations) => {
    if (!chrome.runtime?.id) return shutDown();
    updateContextualUI();
    replaceLogoIcon();
    if (settings.sidepanelSettings.autoExpandSubs) autoExpandSubscriptions();
    scheduleSubCount();

    // Go through all changes:
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        // Only elements (no text, no comments):
        if (node.nodeType !== 1) continue;

        const videoSelectors = [
          'ytd-rich-item-renderer',
          'ytd-video-renderer',
          'ytd-grid-video-renderer',
          'ytd-compact-video-renderer',
          'yt-lockup-view-model',
          'ytd-rich-grid-media',
          'ytd-reel-item-renderer',
          'ytm-shorts-lockup-view-model'
        ];

        // Case A: The added node is a video element:
        if (videoSelectors.some(sel => node.matches && node.matches(sel))) {
          processVideo(node);
        } else {
          // Case B: The node contains video elements:
          videoSelectors.forEach(sel => node.querySelectorAll(sel).forEach(processVideo));
        }

        // YouTube may add the "watched" bar after the card: check its cards again.
        const bar = node.matches(YTFWatched.PROGRESS_SELECTOR)
          ? node : node.querySelector(YTFWatched.PROGRESS_SELECTOR);
        for (let card = bar?.closest(YTFWatched.CARD_SELECTOR); card;
             card = card.parentElement?.closest(YTFWatched.CARD_SELECTOR)) {
          processVideo(card);
        }
      }
    }
  });

  // Start observation:
  const target = document.querySelector('ytd-app') || document.body;
  observer.observe(target, { childList: true, subtree: true });


  // ════════════════════════════════════════════════════════════
  // DISABLE EXTENSION (Reset everything)
  // ════════════════════════════════════════════════════════════
  //
  // Called when the user toggles the extension off.
  // Removes all our CSS classes and elements from the page.
  //
  // After a reload or update of the extension this script stays in open tabs,
  // without access to it. Take everything back and stop, instead of failing on
  // every timer; a reloaded tab gets the new script.
  const timers = [];
  function every(ms, task) {
    timers.push(setInterval(() => (chrome.runtime?.id ? task() : shutDown()), ms));
  }
  function shutDown() {
    timers.forEach(clearInterval);
    observer.disconnect();
    if (!extensionEnabled) return;
    extensionEnabled = false;
    disableAll();
  }

  function disableAll() {
    // Put comments and recommendations back (extensionEnabled is false here):
    updateSwap();
    // ... and YouTube's own titles:
    updateTitles();
    // Remove the check buttons and the channel picker:
    YTFWatched.configure({ enabled: false });
    YTFPicker.configure({ enabled: false });
    YTFSort.configure({ enabled: false });

    // Remove our style tags:
    document.getElementById('yt-filter-priority-styles')?.remove();

    // Remove all our body classes:
    document.body.className = document.body.className
      .replace(/\bhide-[^ ]+/g, '')
      .replace(/\bside-hide-[^ ]+/g, '');

    // Show all hidden videos:
    document.querySelectorAll('[data-filtered]').forEach(el => {
      el.style.display = '';
      el.removeAttribute('hidden');
      el.dataset.filtered = '';
    });

    // Remove all our block buttons:
    document.querySelectorAll(
      '.ytf-block-btn, .ytf-block-channel-header, .ytf-block-channel-name-icon, .yt-filter-block-btn, .yt-filter-block-btn-header'
    ).forEach(el => el.remove());

    // Remove the injected funnel icon (the style tag that hid the play
    // triangle is already gone, so without this the funnel would float
    // on top of the restored triangle):
    document.querySelectorAll('.ytf-filter-logo-path').forEach(el => el.remove());

    // Remove the subscription counter:
    removeSubCount();

    // Reset logo redirect listener:
    const logo = document.querySelector('a#logo');
    if (logo) logo.dataset.intercepted = '';
  }


  // ════════════════════════════════════════════════════════════
  // CHANNEL PAGE: Insert block button
  // ════════════════════════════════════════════════════════════
  //
  // When the user visits a channel page, two elements are inserted:
  // 1. 🚫 icon NEXT TO THE CHANNEL NAME
  // 2. "🚫 Block Channel" BUTTON NEXT TO SUBSCRIBE
  //
  function processChannelPage() {
    if (!extensionEnabled) return;
    const path = window.location.pathname;

    const isChannelPage = path.startsWith('/@') ||
                          path.startsWith('/channel/') ||
                          path.startsWith('/c/');
    if (!isChannelPage) return;

    const { text: chanName, handle: chanHandle } = getCurrentPageChannel();
    const handleToBlock = chanHandle || chanName;
    if (!handleToBlock) return;

    const normHandle = normalizeText(handleToBlock);
    const normName   = normalizeText(chanName);

    const isBlocked = (settings.blockedChannels || []).some(b => {
      const bHandle = normalizeText(typeof b === 'string' ? b : b.handle);
      const bName   = normalizeText(typeof b === 'string' ? b : (b.name || b.handle));
      return bHandle === normHandle || bHandle === normName ||
             bName   === normHandle || bName   === normName;
    });

    if (isBlocked) {
      window.location.replace('/');
      return;
    }

    // The header of the current layout holds the name in a heading only.
    const heading = chanName ||
      document.querySelector('ytd-browse:not([hidden]) yt-page-header-renderer h1')?.textContent.trim();
    if (settings.detoxSettings.blockButtons === false || YTFPicker.isSubscribed(heading, chanHandle)) {
      document.querySelectorAll('.ytf-block-channel-header, .ytf-block-channel-name-icon')
        .forEach(el => el.remove());
      return;
    }

    const blockThisChannel = () => {
      if (confirm(`Block "${chanName || handleToBlock}"? All videos from this channel will be hidden everywhere.`)) {
        YTFStore.load(['blockedChannels'], (data) => {
          const list = (data.blockedChannels || []).map(b =>
            typeof b === 'string' ? { handle: b, name: b } : b
          );
          if (!list.some(b => normalizeText(b.handle) === normHandle)) {
            list.push({ handle: handleToBlock, name: chanName || handleToBlock, addedAt: Date.now() });
            settings.blockedChannels = list;
            YTFStore.save({ blockedChannels: list }, () => {
              window.location.replace('/');
            });
          }
        });
      }
    };

    // 1. 🚫 icon next to the channel name
    if (!document.querySelector('.ytf-block-channel-name-icon')) {
      const channelTitleEl =
        document.querySelector('#page-header yt-dynamic-text-view-model') ||
        document.querySelector('#channel-header #channel-name')           ||
        document.querySelector('yt-page-header-renderer #title')          ||
        document.querySelector('#inner-header-container #channel-name');

      if (channelTitleEl) {
        const iconBtn = document.createElement('button');
        iconBtn.className = 'ytf-block-channel-name-icon';
        iconBtn.textContent = '🚫';
        iconBtn.title = `Block this channel`;
        Object.assign(iconBtn.style, {
          background:    'none',
          border:        'none',
          cursor:        'pointer',
          fontSize:      '20px',
          marginLeft:    '10px',
          opacity:       '0.6',
          verticalAlign: 'middle',
          display:       'inline-flex',
          alignItems:    'center',
          transition:    'opacity 0.2s, transform 0.2s'
        });
        iconBtn.addEventListener('mouseenter', () => {
          iconBtn.style.opacity   = '1';
          iconBtn.style.transform = 'scale(1.15)';
        });
        iconBtn.addEventListener('mouseleave', () => {
          iconBtn.style.opacity   = '0.6';
          iconBtn.style.transform = 'scale(1)';
        });
        iconBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); blockThisChannel(); };
        channelTitleEl.appendChild(iconBtn);
      }
    }

    // 2. "🚫 Block Channel" button next to subscribe
    if (!document.querySelector('.ytf-block-channel-header')) {
      const subscribeBtn =
        document.querySelector('ytd-subscribe-button-renderer') ||
        document.querySelector('yt-subscribe-button-shape')     ||
        document.querySelector('button[aria-label*="bbonn"]')   ||
        document.querySelector('button[aria-label*="ubscri"]');

      if (!subscribeBtn) return;

      const headerBtn = document.createElement('button');
      headerBtn.className = 'ytf-block-channel-header';
      headerBtn.textContent = '🚫 Block Channel';
      Object.assign(headerBtn.style, {
        backgroundColor: '#cc0000',
        color:           'white',
        border:          'none',
        borderRadius:    '18px',
        padding:         '0 14px',
        height:          '36px',
        cursor:          'pointer',
        fontWeight:      '500',
        fontSize:        '14px',
        display:         'inline-flex',
        alignItems:      'center',
        marginLeft:      '8px',
        flexShrink:      '0',
        transition:      'background-color 0.2s'
      });
      headerBtn.addEventListener('mouseenter', () => headerBtn.style.backgroundColor = '#aa0000');
      headerBtn.addEventListener('mouseleave', () => headerBtn.style.backgroundColor = '#cc0000');
      headerBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); blockThisChannel(); };
      subscribeBtn.insertAdjacentElement('afterend', headerBtn);
    }
  }


  // ════════════════════════════════════════════════════════════
  // PICTURE-IN-PICTURE (SCROLL)
  // ════════════════════════════════════════════════════════════
  //
  // Floats the player in the corner while its place on the watch page is
  // scrolled out of view. That place is #player-container: YouTube moves it
  // between the normal column and the full-width area (theater mode,
  // fullscreen), so no other element can be used to tell where the player is.
  // In fullscreen the player never floats.
  function updatePip() {
    const floating = document.body.classList.contains('ytf-pip-active');
    let float = false;

    if (extensionEnabled && settings.detoxSettings.pipOnScroll &&
        window.location.pathname.startsWith('/watch') && !document.fullscreenElement) {
      const place = document.querySelector('#player-container.ytd-watch-flexy');
      const video = document.querySelector('ytd-watch-flexy video.html5-main-video');
      if (place && video) {
        const box = place.getBoundingClientRect();
        const inView = Math.min(box.bottom, window.innerHeight) - Math.max(box.top, 0);
        // Less than 10% in view. A paused video does not start floating,
        // but one that floats already stays where it is.
        float = box.height > 0 && inView < box.height * 0.1 && (floating || !video.paused);
      }
    }

    if (float === floating) return;
    document.body.classList.toggle('ytf-pip-active', float);
    // The player fits its picture to the new size only after a resize event.
    window.dispatchEvent(new Event('resize'));
  }


  // ════════════════════════════════════════════════════════════
  // SWAP COMMENTS AND RECOMMENDATIONS (watch page)
  // ════════════════════════════════════════════════════════════
  //
  // Puts the comments to the right of the video and the recommended videos
  // below it. Two elements change places, and a marker remembers where each
  // came from:
  //   ytd-comments#comments                    → right column, after #related
  //   ytd-watch-next-secondary-results-renderer → old place of the comments
  // The #related wrapper itself stays where it is: YouTube moves it below the
  // video in narrow windows. There, and while comments are hidden, YouTube's
  // normal layout applies.
  //
  // The comments must be readable while the video stays on screen. So their box
  // always ends at the bottom of the window, and in theater mode the right
  // column is placed beside the video instead of below it.
  const swapMarkers = new Map(); // moved element → marker at its original place

  function moveWithMarker(el, target) {
    swapMarkers.get(el)?.remove();
    const marker = document.createComment('ytf-swap');
    el.before(marker);
    swapMarkers.set(el, marker);
    target.after(el);
  }

  function updateSwap() {
    const watch = document.querySelector('ytd-watch-flexy');
    const wanted = extensionEnabled && !!settings.detoxSettings.swapComments &&
      !!watch && watch.hasAttribute('is-two-columns_') &&
      !document.body.classList.contains('hide-comments');
    if (!wanted) { undoSwap(); return; }

    const related = watch.querySelector('#secondary-inner > #related');
    const comments = watch.querySelector('ytd-comments#comments');
    if (!related || !comments) return;

    let moved = false;
    if (comments.parentElement !== related.parentElement) {
      moveWithMarker(comments, related);
      moved = true;
    }
    const list = related.querySelector(':scope > ytd-watch-next-secondary-results-renderer');
    const oldPlace = swapMarkers.get(comments);
    if (list && oldPlace?.isConnected) {
      moveWithMarker(list, oldPlace);
      moved = true;
    }
    if (moved) document.body.classList.add('ytf-swap-active');
    placeColumnInTheater(watch, comments);
    fitComments();
  }

  function undoSwap() {
    if (swapMarkers.size === 0) return;
    // Recommendations first, so that they leave the place of the comments free.
    [...swapMarkers].reverse().forEach(([el, marker]) => {
      if (marker.isConnected) marker.replaceWith(el);
      el.style.removeProperty('--ytf-comments-height');
    });
    swapMarkers.clear();
    const wasBeside = document.body.classList.contains('ytf-swap-theater');
    document.body.classList.remove('ytf-swap-active', 'ytf-swap-theater');
    // The player fits its picture to its old width only after a resize event.
    if (wasBeside) window.dispatchEvent(new Event('resize'));
  }

  // In theater mode the video spans the page and the right column starts below
  // it. Narrow the video by the column's width and pull the column up beside it.
  // Not in fullscreen, and not while YouTube hides the comments (live streams
  // show their chat in a layout of YouTube's own).
  function placeColumnInTheater(watch, comments) {
    const body = document.body;
    const video = watch.querySelector('#full-bleed-container');
    const column = watch.querySelector('#secondary');
    const beside = watch.hasAttribute('theater') && !document.fullscreenElement &&
      !comments.hidden && !!video && video.offsetHeight > 0 && !!column && column.offsetWidth > 0;
    const was = body.classList.contains('ytf-swap-theater');
    let changed = beside !== was;

    if (beside) {
      const box = column.getBoundingClientRect();
      const lifted = was ? parseFloat(body.style.getPropertyValue('--ytf-column-lift')) || 0 : 0;
      const lift = Math.round(box.top + lifted - video.getBoundingClientRect().top) + 'px';
      const width = Math.round(box.width) + 'px';
      if (body.style.getPropertyValue('--ytf-column-width') !== width) changed = true;
      body.style.setProperty('--ytf-column-width', width);
      body.style.setProperty('--ytf-column-lift', lift);
    }
    body.classList.toggle('ytf-swap-theater', beside);
    // Runs updateSwap again; it finds nothing left to change.
    if (changed) window.dispatchEvent(new Event('resize'));
  }

  // Height of the comment box: from where it is now to the bottom of the window,
  // minus the mini player (225px high, 20px from the bottom) while that floats.
  function fitComments() {
    if (swapMarkers.size === 0) return;
    const comments = document.querySelector('ytd-watch-flexy #secondary-inner > ytd-comments#comments');
    if (!comments) return;
    const miniPlayer = document.body.classList.contains('ytf-pip-active') ? 257 : 0;
    const free = window.innerHeight - Math.max(comments.getBoundingClientRect().top, 0) - 12 - miniPlayer;
    comments.style.setProperty('--ytf-comments-height', Math.max(Math.round(free), 240) + 'px');
  }


  // ════════════════════════════════════════════════════════════
  // ORIGINAL TITLES (undo YouTube's automatic translation)
  // ════════════════════════════════════════════════════════════
  //
  // YouTube shows many titles translated into the visitor's language. Its
  // public oEmbed address returns the title as the creator wrote it. We ask for
  // it once per video and put it in place of the translated one.
  const CARD_TITLES = [
    'a.ytLockupMetadataViewModelTitle', '.yt-lockup-metadata-view-model__title',
    'a.shortsLockupViewModelHostOutsideMetadataEndpoint', '#video-title',
    '.ytp-ce-video-title', '.ytp-videowall-still-info-title', '.ytp-modern-videowall-still-info-title'
  ].join(',');
  const WATCH_TITLES = [
    'ytd-watch-metadata h1 yt-formatted-string',
    'ytd-video-primary-info-renderer h1 yt-formatted-string',
    'yt-video-title-header-view-model h2 span',
    'yt-player-overlay-video-details-renderer h2 span',
    '#movie_player:not(.ad-showing) .ytp-title-link'
  ].join(',');
  const originalTitles = new Map();  // video id → title, null if YouTube gives none
  const titleAsked = new Set();      // ids requested or answered
  const titleWaiting = [];
  const replacedTitles = new Map();  // element → what it showed before
  let titleRequests = 0;
  let replacedTabTitle = null;
  // A page holds hundreds of titles and passes run often: a title element is
  // looked at again only when its text changes or its answer arrives.
  let seenTitles = new WeakMap();   // element → { text, id, done }
  let titlePass = 0;

  const sameText = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

  function fetchTitles() {
    while (titleRequests < 4 && titleWaiting.length) {
      const id = titleWaiting.shift();
      titleRequests++;
      const video = encodeURIComponent('https://www.youtube.com/watch?v=' + id);
      fetch(`${location.origin}/oembed?format=json&url=${video}`, { credentials: 'omit' })
        .then(res => {
          if (res.status === 429 || res.status >= 500) throw new Error('try later');
          return res.ok ? res.json() : null; // e.g. embedding switched off
        })
        .then(data => originalTitles.set(id, data?.title || null))
        .catch(() => setTimeout(() => titleAsked.delete(id), 30000))
        .finally(() => {
          titleRequests--;
          fetchTitles();
          // One pass for all the answers of a moment, not one per answer.
          if (originalTitles.has(id) && !titlePass) {
            titlePass = setTimeout(() => { titlePass = 0; updateTitles(); }, 250);
          }
        });
    }
  }

  // The video a title element belongs to, taken from the link around or beside it.
  function titleVideoId(el) {
    const inList = el.closest('ytd-playlist-panel-video-renderer, ytd-playlist-video-renderer');
    const link = el.closest('a[href]') ||
      el.closest('.ytp-ce-element')?.querySelector('a[href]') ||
      el.closest('ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer, ytd-rich-grid-media, ytd-playlist-panel-video-renderer, ytd-playlist-video-renderer')
        ?.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
    const href = link?.getAttribute('href') || '';
    // A playlist or mix card links to a video, but its title names the list.
    // New cards show that by a stacked thumbnail, older ones only by the link.
    const lockup = el.closest('yt-lockup-view-model');
    if (lockup) {
      if (lockup.querySelector('yt-collection-thumbnail-view-model')) return null;
    } else if (href.includes('list=') && !href.includes('index=') && !inList) {
      return null;
    }
    return href.match(/(?:[?&]v=|\/shorts\/)([\w-]{11})/)?.[1] || null;
  }

  function showOriginal(el, id) {
    const shown = el.textContent.trim();
    if (!id || !shown) return;
    if (!originalTitles.has(id)) {
      if (!titleAsked.has(id)) {
        titleAsked.add(id);
        titleWaiting.push(id);
        fetchTitles();
      }
      return;
    }
    const title = originalTitles.get(id);
    if (!title || sameText(shown, title)) return;

    // Change the text nodes only, so that YouTube's own elements stay intact.
    const nodes = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) nodes.push(walker.currentNode);
    if (!nodes.length) return;
    const saved = { title, texts: nodes.map(n => [n, n.nodeValue]), attributes: [] };
    nodes.forEach((n, i) => { n.nodeValue = i === 0 ? title : ''; });

    // Tooltip and screen reader text carry the translated title too.
    for (const [node, name] of [[el, 'title'], [el, 'aria-label'], [el.parentElement, 'title']]) {
      const value = node?.getAttribute(name);
      if (!value || !value.includes(shown)) continue;
      saved.attributes.push([node, name, value]);
      node.setAttribute(name, value.replace(shown, () => title));
    }
    replacedTitles.set(el, saved);

    // A card hidden because of its translated title is judged again.
    const card = el.closest('ytd-rich-item-renderer, ytd-video-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model');
    if (card?.dataset.filtered === 'true_blocked') card.dataset.filtered = '';
  }

  function showOriginalTabTitle(id) {
    const title = originalTitles.get(id);
    const parts = document.title.match(/^(\(\d+\+?\) )?(.+) - YouTube$/);
    if (!title || !parts || sameText(parts[2], title)) return;
    const ours = `${parts[1] || ''}${title} - YouTube`;
    replacedTabTitle = { theirs: document.title, ours };
    document.title = ours;
  }

  function restoreTitles() {
    for (const [el, saved] of replacedTitles) {
      if (!sameText(el.textContent, saved.title)) continue; // YouTube changed it meanwhile
      saved.texts.forEach(([node, value]) => { node.nodeValue = value; });
      saved.attributes.forEach(([node, name, value]) => node.setAttribute(name, value));
    }
    replacedTitles.clear();
    seenTitles = new WeakMap();
    if (replacedTabTitle && document.title === replacedTabTitle.ours) document.title = replacedTabTitle.theirs;
    replacedTabTitle = null;
  }

  function showOriginalOnCard(el) {
    const seen = seenTitles.get(el);
    const same = seen?.text === el.textContent;
    if (same && (seen.done || (!originalTitles.has(seen.id) && titleAsked.has(seen.id)))) return;
    // Hidden whatever it is called: no need to ask for its title.
    if (el.closest('[data-ytf-title-moot]')) return;
    const id = titleVideoId(el);
    if (!id) return;
    const done = originalTitles.has(id);
    showOriginal(el, id);
    seenTitles.set(el, { text: el.textContent, id, done });
  }

  function updateTitles() {
    if (!extensionEnabled || !settings.detoxSettings.originalTitles) {
      restoreTitles();
      return;
    }
    for (const el of replacedTitles.keys()) if (!el.isConnected) replacedTitles.delete(el);
    document.querySelectorAll(CARD_TITLES).forEach(showOriginalOnCard);
    const id = location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;
    if (id) {
      document.querySelectorAll(WATCH_TITLES).forEach(el => showOriginal(el, id));
      showOriginalTabTitle(id);
    }
  }


  // ════════════════════════════════════════════════════════════
  // MESSAGE LISTENER: Receive commands from popup
  // ════════════════════════════════════════════════════════════
  //
  // The popup (popup.js) can send messages to this content script.
  // Currently only 'refresh' is used to reload settings.
  //
  chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'refresh') loadSettings();
  });


  // ════════════════════════════════════════════════════════════
  // START: Execute everything
  // ════════════════════════════════════════════════════════════

  // Filter everything immediately on first load:
  filterAll();
  processChannelPage();
  replaceLogoIcon();

  // Mini player: react at once to scrolling and fullscreen; the timer covers
  // everything else (theater mode, navigation, play and pause).
  window.addEventListener('scroll', updatePip, { passive: true });
  document.addEventListener('fullscreenchange', updatePip);
  every(500, updatePip);

  // Swapped layout: follow window size changes and fullscreen; the timer covers
  // theater mode and elements that YouTube renders late.
  window.addEventListener('resize', updateSwap);
  window.addEventListener('scroll', fitComments, { passive: true });
  document.addEventListener('fullscreenchange', updateSwap);
  every(500, updateSwap);

  // Original titles: YouTube adds and rewrites titles all the time.
  every(700, updateTitles);

  // On YouTube navigation (SPA: Single Page App Navigation):
  window.addEventListener('yt-navigate-finish', () => {
    updateContextualUI();
    YTFPicker.render();
    document.documentElement.style.minHeight = '';
    refilter(); // watched and picker rules depend on the page
    if (settings.sidepanelSettings.autoExpandSubs) autoExpandSubscriptions();
    scheduleSubCount();
    setTimeout(filterAll, 1000); // Wait 1s for page rendering
    processChannelPage();
    replaceLogoIcon();
    updatePip();
    updateSwap();
    updateTitles();
    // The comment box has its own scroll position: start at the top again.
    if (swapMarkers.size) document.querySelector('ytd-watch-flexy ytd-comments#comments')?.scrollTo(0, 0);
  });

  // Backup: Filter everything again every 3 seconds.
  // This catches elements that the observer or navigate-finish event missed.
  every(3000, () => {
    filterAll();
    processChannelPage();
    replaceLogoIcon();
    scheduleSubCount();
  });

  // Restart the feed if YouTube stops loading more videos:
  every(1000, nudgeStuckFeed);

  // ════════════════════════════════════════════════════════════
  // INTERNAL HIDE QUEUE: Process one hide action at a time
  // ════════════════════════════════════════════════════════════
  //
  // Why a queue? 
  //   YouTube only allows ONE menu to be open at a time.
  //   If we try to click 10 buttons at once, they will cancel each other out.
  //
  let nativeHideQueue = [];
  let isProcessingQueue = false;

  function addToNativeHideQueue(videoNode, isChannelBlocked) {
    if (videoNode.dataset.nativelyHidden) return;
    videoNode.dataset.nativelyHidden = 'queued';
    nativeHideQueue.push({ node: videoNode, isChannelBlocked });
    processNativeHideQueue();
  }

  async function processNativeHideQueue() {
    if (isProcessingQueue || nativeHideQueue.length === 0) return;
    isProcessingQueue = true;

    while (nativeHideQueue.length > 0) {
      const task = nativeHideQueue.shift();
      try {
        await triggerNativeHide(task.node, task.isChannelBlocked);
      } catch (err) {
        console.error('[YTF] Queue Task Failed:', err);
      }
      // Wait a bit between actions to stay under the radar and let UI settle
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    isProcessingQueue = false;
  }

  // Opens a card's "three dots" menu with a click that does not bubble. A plain
  // menuBtn.click() bubbles up to the card, which YouTube treats as a click on
  // the card itself: it opens the video, or the Short, which then plays muted
  // because the click was not made by the user.
  function openMenuQuietly(menuBtn) {
    menuBtn.dispatchEvent(new MouseEvent('click', { bubbles: false, cancelable: true, view: window }));
  }

  async function triggerNativeHide(videoNode, isChannelBlocked) {
    videoNode.dataset.nativelyHidden = 'true';

    // 1. Find the "three dots" menu button
    const menuBtn = videoNode.querySelector(
      'button[aria-label*="menu"], yt-icon-button#button, .dropdown-trigger, #menu button, [id="menu"] [id="button"]'
    );
    if (!menuBtn) {
      console.debug('[YTF] No menu button found for video');
      return;
    }

    // Temporarily show the video so the menu can be opened (YouTube logic)
    const oldDisplay = videoNode.style.display;
    const oldOpacity = videoNode.style.opacity;
    const oldPosition = videoNode.style.position;

    videoNode.style.setProperty('display', 'block', 'important');
    videoNode.style.setProperty('opacity', '0.01', 'important');
    videoNode.style.setProperty('position', 'relative', 'important');
    videoNode.style.setProperty('min-height', '20px', 'important');

    try {
      console.debug('[YTF] Triggering menu for:', getVideoTitle(videoNode));
      
      // Emulate hover to ensure YouTube's menu logic is ready
      menuBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      menuBtn.scrollIntoView({ block: 'center', inline: 'center' });
      
      await new Promise(resolve => setTimeout(resolve, 100));
      openMenuQuietly(menuBtn);
      
      // 2. Wait for the menu and retry if items aren't loaded yet
      for (let attempt = 0; attempt < 4; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 500));

        // Search for menu items using broader selectors
        const menuItems = document.querySelectorAll(
          'ytd-menu-service-item-renderer, tp-yt-paper-item, ytd-menu-navigation-item-renderer, #items.ytd-menu-popup-renderer > *'
        );

        if (menuItems.length === 0) {
          // If no items found, try clicking the button again (sometimes first click fails)
          if (attempt === 1) openMenuQuietly(menuBtn);
          continue;
        }

        let targetItem = null;
        const searchTerms = isChannelBlocked 
          ? ['recommend', 'empfehlen', 'recomendar', 'recommander', 'kanal nicht', 'don\'t recommend'] 
          : ['interested', 'interesse', 'interesa', 'intéressé', 'interessa', 'ausblenden', 'hide'];

        // Path for "Not interested" icon (circle with slash) - matches your screenshot!
        const hideIconPath = 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9C4.63 15.55 4 13.85 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1c1.06 1.35 1.69 3.05 1.69 4.9 0 4.42-3.58 8-8 8z';

        for (const item of menuItems) {
          const text = (item.innerText || item.textContent || '').toLowerCase();
          
          // Strategy A: Match by text
          const textMatch = searchTerms.some(term => text.includes(term));
          
          // Strategy B: Match by Icon Path (very robust)
          let iconMatch = false;
          const svgPath = item.querySelector('path');
          if (svgPath && svgPath.getAttribute('d') === hideIconPath) {
            iconMatch = true;
          }

          if (textMatch || iconMatch) {
            targetItem = item;
            break;
          }
        }

        if (targetItem) {
          console.log('[YTF] Natively hiding:', getVideoTitle(videoNode));
          targetItem.click();
          
          // Give YouTube a moment to process the click before closing
          await new Promise(resolve => setTimeout(resolve, 200));
          break; 
        }
      }

      // Close menu
      document.body.click();

    } catch (err) {
      console.error('[YTF] Error during native hide:', err);
    } finally {
      // Restore hidden state
      videoNode.style.setProperty('display', oldDisplay);
      videoNode.style.setProperty('opacity', oldOpacity);
      videoNode.style.setProperty('position', oldPosition);
      videoNode.style.removeProperty('min-height');
    }
  }

})(); // End of IIFE
