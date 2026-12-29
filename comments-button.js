// Comments button under the video, beside YouTube's own buttons: one click shows
// or hides the comments. content.js decides what the current state is and what a
// click changes; this file only draws the button.
(function () {
  const ACTIONS = 'ytd-watch-flexy ytd-watch-metadata #actions #top-level-buttons-computed';
  const BUBBLE = ['M4 4.5h16v12.2H9.2L4 20.5z', 'M8 9h8', 'M8 12.5h5'];
  const SLASH = 'M3 3l18 18';

  let button = null;
  let shown = null; // state the button currently shows
  let onToggle = () => {};

  const text = (key, fallback) => (chrome.runtime?.id && chrome.i18n.getMessage(key)) || fallback;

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
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'ytf-comments-btn';
    el.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      onToggle();
    });
    return el;
  }

  function paint(commentsShown) {
    if (commentsShown === shown) return;
    shown = commentsShown;
    const label = shown
      ? text('commentsButtonHide', 'Hide comments')
      : text('commentsButtonShow', 'Show comments');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.replaceChildren(icon(shown ? BUBBLE : [...BUBBLE, SLASH]));
  }

  function remove() {
    // Also a button left behind by an earlier copy of the extension.
    document.querySelectorAll('.ytf-comments-btn').forEach(el => el.remove());
    button = null;
    shown = null;
  }

  // Safe to call on every change of the page: it touches the page only when
  // the button is missing or its state changed.
  function render({ enabled, hidden }) {
    // YouTube hides the whole section where a video has no comments (live chat).
    // While the user hides the comments the button stays in any case: it is
    // the way to bring them back.
    const usable = enabled && location.pathname === '/watch' &&
      (hidden || !document.querySelector('ytd-watch-flexy ytd-comments#comments')?.hidden);
    const actions = usable && document.querySelector(ACTIONS);
    if (!actions) {
      if (button) remove();
      return;
    }
    if (!button) {
      remove();
      button = build();
    }
    paint(!hidden);
    if (button.parentElement !== actions) actions.appendChild(button);
  }

  globalThis.YTFCommentsButton = {
    start(handler) { onToggle = handler; },
    render,
    remove,
  };
})();
