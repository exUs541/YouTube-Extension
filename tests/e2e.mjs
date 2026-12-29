// End-to-end test of "Hide Watched Videos" and the channel picker with the real
// extension in a headless browser. youtube.com is answered with the fixture
// pages below, so no network, account or consent dialog is involved.
//
//   node tests/e2e.mjs [brave|edge] [--shots <dir>]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSERS = {
  brave: 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',
  edge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
};
const browserName = process.argv[2] || 'brave';
const shotsAt = process.argv.indexOf('--shots');
const SHOTS = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ── Fixture pages ────────────────────────────────────────
const vid = key => `vid${key}`.padEnd(11, '0');
const VIDEOS = [
  { key: 'A1', channel: 'Alpha' },
  { key: 'A2', channel: 'Alpha', progress: 100 },
  { key: 'A3', channel: 'Alpha', progress: 30 },
  { key: 'B1', channel: 'Beta' },
  { key: 'B2', channel: 'Beta' },        // preseeded as watched
  { key: 'G1', channel: 'Gamma' },
  { key: 'G2', channel: 'Gamma' },       // dismissed with YouTube's "Hide"
  { key: 'D1', channel: 'Delta' },       // not subscribed: not in the sidebar
];

const card = ({ key, channel, progress }) => `
<ytd-rich-item-renderer id="${key}">
 <yt-lockup-view-model>
  <a class="ytLockupViewModelContentImage" href="/watch?v=${vid(key)}">
   <yt-thumbnail-view-model><div class="thumb">${key}</div>
    <yt-thumbnail-bottom-overlay-view-model>${progress === undefined ? '' : `
     <yt-thumbnail-overlay-progress-bar-view-model><div class="ytThumbnailOverlayProgressBarHostWatchedProgressBar">
       <div class="ytThumbnailOverlayProgressBarHostWatchedProgressBarSegment" style="width: ${progress}%;"></div>
     </div></yt-thumbnail-overlay-progress-bar-view-model>`}
    </yt-thumbnail-bottom-overlay-view-model>
   </yt-thumbnail-view-model>
  </a>
  <yt-lockup-metadata-view-model>
   <h3><a class="ytLockupMetadataViewModelTitle" href="/watch?v=${vid(key)}">Video ${key}</a></h3>
   <yt-content-metadata-view-model><div class="ytContentMetadataViewModelMetadataRow"><span><a href="/@${channel.toLowerCase()}">${channel}</a></span></div></yt-content-metadata-view-model>
   <div class="ytLockupMetadataViewModelMenuButton"><button class="menu" id="menu-${key}">menu</button></div>
  </yt-lockup-metadata-view-model>
 </yt-lockup-view-model>
</ytd-rich-item-renderer>`;

const guideEntry = name => `
<ytd-guide-entry-renderer><a href="/@${name.toLowerCase()}" title="${name}">${name === 'Gamma' ? '' : `
 <img src="https://www.youtube.com/avatar/${name}" width="24" height="24" alt="">`}
 <yt-formatted-string class="title">${name}</yt-formatted-string></a></ytd-guide-entry-renderer>`;

// YouTube's newer sidebar: one section for everything, the groups are inside it.
const entryTo = (name, href) => `<ytd-guide-entry-renderer><a href="${href}">${name}</a></ytd-guide-entry-renderer>`;
const group = (name, href, items) => `
<ytd-guide-collapsible-section-entry-renderer is-expanded data-name="${name}">
 <div id="header"><ytd-guide-entry-renderer id="header-entry"><a ${href ? `href="${href}"` : ''}><yt-formatted-string class="title">${name}</yt-formatted-string></a></ytd-guide-entry-renderer></div>
 <div id="section-items">${items}</div>
</ytd-guide-collapsible-section-entry-renderer>`;
const named = (name, html) => html.replace('<ytd-guide-entry-renderer>', `<ytd-guide-entry-renderer data-name="${name}">`);
const oneSectionGuide = () => `
<ytd-guide-renderer><ytd-guide-section-renderer><div id="items">
 ${named('Home', entryTo('Home', '/'))}
 <ytd-guide-entry-renderer data-name="Shorts"><a title="Shorts"><svg width="24" height="24"><path d="m13.467 1.19-8 4.7"/></svg>Shorts</a></ytd-guide-entry-renderer>
 ${group('You', '/feed/you', entryTo('History', '/feed/history'))}
 ${group('Subscriptions', '/feed/subscriptions', ['Gamma', 'Alpha', 'Beta'].map(guideEntry).join(''))}
 ${named('Movies', entryTo('Movies', '/feed/storefront'))}
 ${named('Music', entryTo('Music', '/channel/UC-9-kyTW8ZkZNDHQJ6FgpwQ'))}
 ${named('Live', entryTo('Live', '/channel/UC4R8DWoMoI7CAwX8_LjQHig'))}
 ${group('More', '', entryTo('Premium', '/premium') + entryTo('YouTube Music', 'https://music.youtube.com/'))}
</div></ytd-guide-section-renderer>
<ytd-guide-footer-renderer data-name="Footer">About</ytd-guide-footer-renderer></ytd-guide-renderer>`;

const asked = []; // ids whose original title the extension asked for
function page(url) {
  const { pathname, searchParams } = new URL(url);
  // The original title, as YouTube's oEmbed address gives it.
  if (pathname === '/oembed') {
    const id = searchParams.get('url').split('v=')[1];
    asked.push(id);
    return JSON.stringify({ title: `Original ${VIDEOS.find(v => vid(v.key) === id)?.key}` });
  }
  if (pathname.startsWith('/avatar/')) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="12" fill="#c33"/></svg>';
  }
  // A channel page, as far as the block buttons beside its name need it.
  const channel = pathname.match(/^\/@([a-z]+)\/videos$/)?.[1];
  const header = channel ? `<div id="page-header"><yt-page-header-renderer>
    <yt-dynamic-text-view-model><h1>${channel[0].toUpperCase() + channel.slice(1)}</h1></yt-dynamic-text-view-model>
    <ytd-subscribe-button-renderer></ytd-subscribe-button-renderer></yt-page-header-renderer></div>` : '';
  const subtype = pathname === '/feed/subscriptions' ? 'subscriptions' : 'other';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
   body { margin: 0; display: flex; font: 14px Arial; background: #fff; }
   html[dark] body { background: #0f0f0f; color: #f1f1f1; }
   ytd-guide-renderer { display: block; width: 180px; }
   ytd-guide-entry-renderer, ytd-guide-section-renderer { display: block; padding: 4px 8px; }
   ytd-browse { display: block; flex: 1; }
   ytd-rich-grid-renderer { display: flex; flex-direction: column; }
   ytd-rich-grid-renderer > #contents { display: flex; flex-wrap: wrap; gap: 16px; padding: 16px; }
   ytd-rich-item-renderer, yt-lockup-view-model { display: block; width: 240px; }
   yt-thumbnail-view-model { display: block; }
  .thumb { height: 135px; background: #ccc; display: grid; place-items: center; font-size: 28px; }
   /* What YouTube's own style sheet gives the buttons of its video preview. */
   .ytInlinePlayerControlsTopRightControls { position: absolute; top: 8px; right: 8px; }
   .ytInlinePlayerControlsTopRightControlsCircleButton { width: 40px; height: 40px; margin-bottom: 8px; border-radius: 50%; background: rgba(0, 0, 0, 0.6); }
  </style></head><body><ytd-app style="display:contents">
  <a id="logo"><div id="logo-icon"><svg width="40" height="20" viewBox="0 0 28 20"><g><g><path d="M0 0h28v20H0z"/><path d="M11 6l7 4-7 4z" fill="#fff"/></g></g></svg></div></a>
  ${pathname === '/one-section-sidebar' ? oneSectionGuide() : `<ytd-guide-renderer><ytd-guide-section-renderer>
    <ytd-guide-entry-renderer id="header-entry"><a href="/feed/subscriptions"><yt-formatted-string class="title">Subscriptions</yt-formatted-string></a></ytd-guide-entry-renderer>
    ${['Alpha', 'Beta', 'Gamma'].map(guideEntry).join('')}
  </ytd-guide-section-renderer></ytd-guide-renderer>`}
  ${pathname === '/watch' ? `<ytd-watch-flexy is-two-columns_ theater style="display:block;flex:1">
    <div id="full-bleed-container" style="height:200px;background:#000"></div>
    <div id="columns" style="display:flex;justify-content:center">
      <div id="primary" style="width:200px"><ytd-watch-metadata>
        <ytd-channel-name><a href="/@alpha">Alpha</a></ytd-channel-name>
        <div id="actions"><div id="top-level-buttons-computed"></div></div>
      </ytd-watch-metadata><ytd-comments id="comments" style="display:block">Comments</ytd-comments></div>
      <div id="secondary" style="width:120px"><div id="secondary-inner"><div id="related"></div></div></div>
    </div></ytd-watch-flexy>` : ''}
  <ytd-browse page-subtype="${subtype}">${header}<ytd-rich-grid-renderer><div id="contents">
    ${VIDEOS.map(card).join('')}
  </div></ytd-rich-grid-renderer></ytd-browse>
  <div id="popup-menu" style="position:fixed;right:20px;bottom:20px">
    <yt-list-item-view-model id="hide-item" style="display:block;padding:12px;background:#eee">Ausblenden</yt-list-item-view-model>
  </div></ytd-app><script>
  // What YouTube keeps on its cards: the commands of the three-dot menu.
  window.sentToYouTube = [];
  document.querySelector('ytd-app').addEventListener('yt-action',
    event => window.sentToYouTube.push(event.detail.args[1].feedbackEndpoint.feedbackToken));
  // As on YouTube today: \`data\` is a Symbol, the real data is behind a function.
  document.querySelectorAll('ytd-rich-item-renderer').forEach(el => {
    el.data = Symbol('data');
    el.rawProps = { data: () => ({ content: { menu: { listItems: [
      { listItemViewModel: { title: 'Save', command: { addToPlaylistCommand: {} } } },
      { listItemViewModel: { title: 'Hide', command: { feedbackEndpoint: { feedbackToken: 'hide-' + el.id } } } },
    ] } } }) };
  });
  </script></body></html>`;
}

// ── DevTools protocol over a pipe ────────────────────────
// The extension runs from a throw-away copy and with sync off: Edge signs a new
// profile in by itself and would otherwise sync the test settings into the
// account, under the id of the extension loaded from this folder.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ytf-e2e-'));
const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ytf-ext-'));
const SKIP = new Set(['.git', '.github', 'docs', 'store-assets', 'tests']);
for (const name of fs.readdirSync(ROOT)) {
  if (!SKIP.has(name)) fs.cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
}
const proc = spawn(BROWSERS[browserName], [
  '--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--disable-sync',
  `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required', '--window-size=1280,800', 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

let nextId = 1;
const waiting = new Map();
const handlers = [];
const errors = [];
let buffer = '';
proc.stdio[4].on('data', chunk => {
  buffer += chunk.toString('utf8');
  let end;
  while ((end = buffer.indexOf('\0')) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    } else {
      handlers.forEach(handler => handler(message));
    }
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  proc.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  return new Promise((resolve, reject) => waiting.set(id, { resolve, reject }));
}

async function openTab() {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  handlers.push(message => {
    if (message.sessionId !== sessionId) return;
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params;
      send('Fetch.fulfillRequest', {
        requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: request.url.includes('/oembed?') ? 'application/json'
          : request.url.includes('/avatar/') ? 'image/svg+xml' : 'text/html; charset=utf-8' }],
        body: Buffer.from(page(request.url)).toString('base64'),
      }, sessionId).catch(() => {});
    }
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
  });
  await send('Runtime.enable', {}, sessionId);
  await send('Page.enable', {}, sessionId);
  await send('Fetch.enable', { patterns: [{ urlPattern: 'https://www.youtube.com/*' }] }, sessionId);

  const tab = {
    async evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate',
        { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    },
    async goto(url) {
      await send('Page.navigate', { url }, sessionId);
      await sleep(1500);
    },
    async mouse(type, { x, y }) {
      await send('Input.dispatchMouseEvent',
        { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 }, sessionId);
    },
    async point(selector, scroll = true) { // moves the mouse onto an element
      await send('Page.bringToFront', {}, sessionId); // background tabs do not draw
      const at = await tab.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (${scroll}) el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      await tab.mouse('mouseMoved', at);
      await sleep(200);
      return at;
    },
    async click(selector, scroll = true) { // a real (trusted) mouse click
      await tab.point(selector, scroll);
      const at = await tab.point(selector, false); // it may have moved on hover
      await tab.mouse('mousePressed', at);
      await tab.mouse('mouseReleased', at);
      await sleep(400);
    },
    async shot(name) {
      if (!SHOTS) return;
      await send('Page.bringToFront', {}, sessionId);
      await sleep(300);
      const { data } = await send('Page.captureScreenshot', {}, sessionId);
      fs.writeFileSync(path.join(SHOTS, `${browserName}-${name}.png`), Buffer.from(data, 'base64'));
    },
  };
  return tab;
}

// ── Checks ───────────────────────────────────────────────
let failed = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      expected ${JSON.stringify(expected)}\n      got      ${JSON.stringify(actual)}`}`);
}

const VISIBLE = `[...document.querySelectorAll('ytd-rich-item-renderer')]
  .filter(el => getComputedStyle(el).display !== 'none').map(el => el.id)`;
const ALL = VIDEOS.map(v => v.key);

try {
  const { id: extensionId } = await send('Extensions.loadUnpacked', { path: copy });
  const popup = await openTab();
  const popupUrl = `chrome-extension://${extensionId}/popup.html`;
  await popup.goto(popupUrl);
  const store = (area, data) => popup.evaluate(`chrome.storage.${area}.set(${JSON.stringify(data)})`);
  const watched = () => popup.evaluate(
    `chrome.storage.local.get('watchedVideos').then(d => (d.watchedVideos || []).sort())`);

  const tab = await openTab();
  const subs = 'https://www.youtube.com/feed/subscriptions';

  await tab.goto(subs);
  check('off by default: every video shows', await tab.evaluate(VISIBLE), ALL);
  check('off by default: no extra controls',
    await tab.evaluate(`document.querySelectorAll('.ytf-picker, .ytf-watched-btn').length`), 0);

  // The popup shows the new settings as off, tagged "New".
  const NEW_TAGS = `[...document.querySelectorAll('.new-tag')].filter(t => !t.hidden).map(t => t.dataset.new.replace('detox-', ''))`;
  check('popup: new tags', await popup.evaluate(NEW_TAGS),
    ['hide-watched', 'watched-button', 'watched-youtube', 'subs-picker', 'swap-comments', 'original-titles', 'side-sort-subs']);
  // Header and footer: logo and name left, power button right; version left, support centred, feedback right.
  const BOX = selector => `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; })()`;
  const [logo, name, power, page, version, support, feedback, tabs] = await Promise.all(
    ['.top .logo', '.top h1', '#extension-toggle', '.layout', '.bottom .version', '.bottom .support-btn', '.bottom .feedback-link', '.tabs']
      .map(selector => popup.evaluate(BOX(selector))));
  check('popup: logo and name left, power button right in the header',
    [logo[0] < name[0], name[1] < power[0], page[1] - power[1] < 20, power[3] < 56], [true, true, true, true]);
  check('popup: version left, support centred, feedback right in the footer',
    [version[0] < support[0], support[1] < feedback[0], Math.abs((support[0] + support[1]) / 2 - (page[0] + page[1]) / 2) < 2,
     page[3] - feedback[3] < 20], [true, true, true, true]);
  check('popup: the tabs sit between header and footer', [tabs[2] > power[3], tabs[3] < support[2]], [true, true]);
  check('popup: footer links', await popup.evaluate(`[...document.querySelectorAll('.bottom a')].map(a => a.getAttribute('href'))`),
    ['https://www.patreon.com/c/exus541', 'https://chromewebstore.google.com/detail/mbdjpeppmemcbheedochgdejjoenijem/support']);
  check('popup: nothing sticks out, no website or social buttons', await popup.evaluate(
    `[document.querySelector('.layout').scrollHeight <= 600, document.querySelector('.layout').scrollWidth <= 500, document.querySelectorAll('.link-btn, .sidebar-links').length]`),
    [true, true, 0]);
  const MASTER = `chrome.storage.sync.get('extensionEnabled').then(d => [d.extensionEnabled, document.getElementById('extension-toggle').getAttribute('aria-checked'), document.getElementById('extension-toggle').classList.contains('active')])`;
  await popup.click('#extension-toggle');
  check('popup: the power button turns the extension off', await popup.evaluate(MASTER), [false, 'false', false]);
  await popup.shot('popup-off');
  await popup.click('#extension-toggle');
  check('popup: and on again', await popup.evaluate(MASTER), [true, 'true', true]);

  check('popup: threshold hidden while off', await popup.evaluate(`document.getElementById('watched-threshold-row').hidden`), true);
  await popup.click('[data-id="detox-hide-watched"]');
  check('popup: threshold shown, default 80 %', await popup.evaluate(
    `[document.getElementById('watched-threshold-row').hidden, document.getElementById('watched-threshold').value]`), [false, '80']);
  await popup.click('[data-id="detox-subs-picker"]');
  check('popup: new tags gone after use', await popup.evaluate(NEW_TAGS),
    ['watched-button', 'watched-youtube', 'swap-comments', 'original-titles', 'side-sort-subs']);
  await popup.shot('popup');

  // Watched videos.
  await store('local', { watchedVideos: [vid('B2')] });
  await tab.goto(subs);
  check('progress bar and list hide videos, 30 % does not', await tab.evaluate(VISIBLE), ['A1', 'A3', 'B1', 'G1', 'G2', 'D1']);
  await sleep(1500);
  check('progress bar videos are remembered', await watched(), [vid('A2'), vid('B2')]);
  check('one check button per visible card', await tab.evaluate(`document.querySelectorAll('.ytf-watched-btn').length`), 6);

  const BUTTON = id => `(() => {
    const b = document.querySelector('#${id} .ytf-watched-btn'), s = getComputedStyle(b);
    const r = b.getBoundingClientRect(), t = document.querySelector('#${id} .thumb').getBoundingClientRect();
    return [s.opacity, s.pointerEvents, Math.round(t.right - r.right), Math.round(r.top - t.top)];
  })()`;
  check('check button: invisible and not clickable without the mouse',
    (await tab.evaluate(BUTTON('A1'))).slice(0, 2), ['0', 'none']);
  await tab.point('#A1 .thumb');
  await sleep(300);
  check('check button: in the top right corner of the thumbnail',
    await tab.evaluate(BUTTON('A1')), ['1', 'auto', 4, 4]);

  // YouTube's "Watch later" and "Add to queue" take that corner when they come.
  await tab.evaluate(`(() => {
    const t = document.querySelector('#A1 .thumb').getBoundingClientRect();
    const card = document.querySelector('#A1'), c = card.getBoundingClientRect();
    card.style.position = 'relative';
    for (const top of [4, 40]) {
      const b = document.createElement('button');
      b.className = 'yt-corner';
      b.style.cssText = 'position:absolute;width:32px;height:32px;left:' + (t.right - c.x - 36) + 'px;top:' + (t.y - c.y + top) + 'px';
      card.append(b);
    }
  })()`);
  await sleep(500);
  check('check button: third in YouTube\'s column', await tab.evaluate(BUTTON('A1')), ['1', 'auto', 4, 76]);
  await tab.shot('corner-column');
  await tab.evaluate(`document.querySelectorAll('.yt-corner').forEach(b => b.remove())`);
  // YouTube's preview lies over the card while it plays.
  await tab.evaluate(`(() => {
    const t = document.querySelector('#A1 .thumb').getBoundingClientRect();
    const preview = document.createElement('ytd-video-preview');
    preview.style.cssText = 'position:fixed;display:block;z-index:1001;left:' + t.x + 'px;top:' + t.y +
      'px;width:' + t.width + 'px;height:' + t.height + 'px';
    document.body.append(preview);
  })()`);
  await tab.point('ytd-video-preview', false);
  await sleep(300);
  check('check button stays over YouTube\'s preview', (await tab.evaluate(BUTTON('A1'))).slice(0, 2), ['1', 'auto']);
  await tab.shot('check-button');
  await tab.evaluate(`document.querySelector('ytd-video-preview').remove()`);

  // The video preview with its column of buttons: ours joins it.
  await tab.evaluate(`(() => {
    const t = document.querySelector('#A1 .thumb').getBoundingClientRect();
    const preview = document.createElement('ytd-video-preview');
    preview.style.cssText = 'position:fixed;display:block;z-index:1001;left:' + t.x + 'px;top:' + t.y +
      'px;width:' + t.width + 'px;height:' + t.height + 'px';
    preview.innerHTML = '<a href="/watch?v=${vid('A1')}" style="position:absolute;inset:0"></a>' +
      '<div class="ytInlinePlayerControlsTopRightControls"><div class="ytInlinePlayerControlsTopRightControlsCircleButton"></div></div>';
    document.body.append(preview);
  })()`);
  await sleep(500);
  check('preview: the button is the next one in YouTube\'s column', await tab.evaluate(`(() => {
    const boxes = [...document.querySelector('.ytInlinePlayerControlsTopRightControls').children];
    const [mute, ours] = boxes.map(el => el.getBoundingClientRect());
    return [boxes.length, Math.round(ours.x - mute.x), Math.round(ours.y - mute.bottom), Math.round(ours.width)];
  })()`), [2, 0, 8, 40]);
  check('preview: no second check button on top of it', (await tab.evaluate(BUTTON('A1'))).slice(0, 2), ['0', 'none']);
  await tab.shot('preview-column');
  await tab.click('.ytf-preview-btn', false);
  check('preview: its button marks the previewed video', await tab.evaluate(VISIBLE), ['A3', 'B1', 'G1', 'G2', 'D1']);
  check('preview: the click does not open the video', await tab.evaluate('location.pathname'), '/feed/subscriptions');
  await tab.evaluate(`document.querySelector('ytd-video-preview').remove()`);
  await tab.click('.ytf-toast button', false);
  await sleep(1500);

  await tab.click('#A1 .ytf-watched-btn');
  check('check button hides the video', await tab.evaluate(VISIBLE), ['A3', 'B1', 'G1', 'G2', 'D1']);
  check('click did not open the video', await tab.evaluate('location.pathname'), '/feed/subscriptions');
  await tab.shot('toast');
  await tab.click('.ytf-toast button');
  await sleep(1500);
  check('undo brings it back', await tab.evaluate(VISIBLE), ['A1', 'A3', 'B1', 'G1', 'G2', 'D1']);
  check('undo removes it from the list', await watched(), [vid('A2'), vid('B2')]);

  // Marking the last video must not pull the page up although it gets shorter.
  // One video per row, so that the page is longer than the window.
  await tab.evaluate(`document.querySelector('#contents').style.width = '260px'`);
  await tab.evaluate(`window.scrollTo(0, 1e6)`);
  await sleep(300);
  const bottom = await tab.evaluate('scrollY');
  const above = `Math.round(document.querySelector('#G1').getBoundingClientRect().top)`;
  const aboveBefore = await tab.evaluate(above);
  await tab.click('#G2 .ytf-watched-btn', false);
  await sleep(500);
  check('the page does not jump when a video is marked',
    [bottom > 0, await tab.evaluate('scrollY'), await tab.evaluate(above)], [true, bottom, aboveBefore]);
  await tab.click('.ytf-toast button', false);
  await sleep(1500);
  check('nor when it is brought back', [await tab.evaluate('scrollY'), await tab.evaluate(VISIBLE)],
    [bottom, ['A1', 'A3', 'B1', 'G1', 'G2', 'D1']]);
  await tab.evaluate(`window.scrollTo(0, 0)`);
  await sleep(300);
  check('the held height goes away on scrolling up',
    await tab.evaluate(`parseFloat(document.documentElement.style.minHeight) <= innerHeight`), true);
  await tab.evaluate(`document.querySelector('#contents').style.width = ''`);

  // YouTube's own "Hide" applies everywhere too.
  await tab.click('#menu-G2');
  await tab.click('#hide-item');
  await sleep(1500);
  check('native "Hide" is remembered', await watched(), [vid('A2'), vid('B2'), vid('G2')]);

  // Everywhere else, but not in the history.
  await tab.goto('https://www.youtube.com/@alpha/videos');
  check('hidden on a channel page', await tab.evaluate(VISIBLE), ['A1', 'A3', 'B1', 'G1', 'D1']);
  await tab.goto('https://www.youtube.com/feed/history');
  check('visible in the history', await tab.evaluate(VISIBLE), ALL);
  check('no check buttons in the history', await tab.evaluate(`document.querySelectorAll('.ytf-watched-btn').length`), 0);

  const synced = await popup.evaluate(`chrome.storage.sync.get('ytfW0').then(d => (d.ytfW0 || '').length)`);
  check('newest ids are copied to sync storage', synced, 33);

  // Block buttons: none for subscribed channels, none in Subscriptions.
  const BLOCKABLE = `[...document.querySelectorAll('ytd-rich-item-renderer')]
    .filter(el => el.querySelector('.ytf-block-btn')).map(el => el.id)`;
  const PAGE_BUTTONS = `document.querySelectorAll('.ytf-block-channel-header, .ytf-block-channel-name-icon').length`;
  await tab.goto(subs);
  await sleep(2500);
  check('no block button in Subscriptions', await tab.evaluate(BLOCKABLE), []);
  await tab.goto('https://www.youtube.com/');
  await sleep(2500);
  check('elsewhere only for channels not subscribed to', await tab.evaluate(BLOCKABLE), ['D1']);
  await tab.goto('https://www.youtube.com/@alpha/videos');
  await sleep(2500);
  check('no "Block Channel" on a subscribed channel', await tab.evaluate(PAGE_BUTTONS), 0);
  await tab.goto('https://www.youtube.com/@delta/videos');
  await sleep(2500);
  check('"Block Channel" on any other channel', await tab.evaluate(PAGE_BUTTONS), 2);

  const LOGO = `[document.querySelectorAll('.ytf-filter-logo-path').length,
    getComputedStyle(document.querySelector('#logo-icon path:nth-child(2)')).display === 'none']`;
  check('logo icon: on by default', await tab.evaluate(LOGO), [1, true]);
  await popup.goto(popupUrl);
  await popup.click('[data-id="detox-block-buttons"]');
  await popup.click('[data-id="detox-logo-icon"]');
  await tab.goto('https://www.youtube.com/');
  await sleep(3500);
  check('block buttons off: none on the cards', await tab.evaluate(BLOCKABLE), []);
  check('logo icon off: YouTube\'s own logo', await tab.evaluate(LOGO), [0, false]);
  await tab.goto('https://www.youtube.com/@delta/videos');
  await sleep(3500);
  check('block buttons off: none on a channel page', await tab.evaluate(PAGE_BUTTONS), 0);
  await popup.goto(popupUrl);
  await popup.click('[data-id="detox-block-buttons"]');
  await popup.click('[data-id="detox-logo-icon"]');
  for (let tries = 0; tries < 12 && await tab.evaluate(PAGE_BUTTONS) < 2; tries++) await sleep(1000); // the page tab is in the background
  check('both on again, without reload', [await tab.evaluate(PAGE_BUTTONS), (await tab.evaluate(LOGO))[0]], [2, 1]);

  // Sidebar switches in YouTube's newer layout: each hides its own entries only.
  await tab.goto('https://www.youtube.com/one-section-sidebar');
  const hiddenBy = cls => tab.evaluate(`(() => {
    document.body.classList.add('${cls}');
    const gone = [...document.querySelectorAll('[data-name]')].filter(el => !el.getClientRects().length).map(el => el.dataset.name);
    document.body.classList.remove('${cls}');
    return gone;
  })()`);
  for (const [cls, expected] of [
    ['side-hide-home', ['Home']], ['side-hide-shorts', ['Shorts']], ['hide-shorts', ['Shorts']],
    ['side-hide-you', ['You']], ['side-hide-subs', ['Subscriptions']],
    ['side-hide-explore', ['Movies', 'Music', 'Live']], ['side-hide-more', ['More']],
    ['side-hide-report', []], ['side-hide-legal', ['Footer']],
  ]) check(`one-section sidebar: ${cls} hides ${expected.join(', ') || 'nothing'}`, await hiddenBy(cls), expected);
  const COUNT = `document.querySelector('.ytf-sub-count')?.textContent || ''`;
  for (let tries = 0; tries < 12 && !await tab.evaluate(COUNT); tries++) await sleep(1000);
  check('one-section sidebar: the count leaves out Music and Live', await tab.evaluate(COUNT), '(3)');

  // Sorting the subscriptions in the sidebar (upload dates need YouTube itself).
  const ORDER = `[...document.querySelectorAll('ytd-guide-entry-renderer a[href^="/@"]')]
    .filter(a => a.offsetParent).map(a => [a.getBoundingClientRect().top, a.title])
    .sort((a, b) => a[0] - b[0]).map(x => x[1])`;
  check('sorting off by default: no buttons', await tab.evaluate(`document.querySelectorAll('.ytf-sort').length`), 0);
  await popup.goto(popupUrl);
  await popup.click('[data-tab="sidepanel"]');
  await popup.evaluate(`document.querySelector('[data-id="side-sort-subs"]').click()`);
  await sleep(1500);
  await tab.goto('https://www.youtube.com/one-section-sidebar');
  check('sorting on: YouTube\'s order first', [await tab.evaluate(`document.querySelectorAll('.ytf-sort button').length`), await tab.evaluate(ORDER)],
    [3, ['Gamma', 'Alpha', 'Beta']]);
  await tab.click('.ytf-sort [data-sort="az"]');
  check('sorting: A to Z', await tab.evaluate(ORDER), ['Alpha', 'Beta', 'Gamma']);
  await tab.goto('https://www.youtube.com/one-section-sidebar');
  check('sorting: A to Z survives a reload', await tab.evaluate(ORDER), ['Alpha', 'Beta', 'Gamma']);
  await tab.click('.ytf-sort [data-sort="youtube"]');
  check('sorting: back to YouTube\'s order', await tab.evaluate(ORDER), ['Gamma', 'Alpha', 'Beta']);

  // Channel picker.
  await tab.goto(subs);
  const PICKS = `[...document.querySelectorAll('.ytf-pick')].map(b => b.getAttribute('aria-pressed'))`;
  const LISTED = `[...document.querySelectorAll('ytd-guide-entry-renderer a[href^="/@"]')]
    .filter(a => a.offsetParent).map(a => a.title)`;
  check('sidebar: search field above the channels, a checkbox per channel',
    await tab.evaluate(`[!!document.querySelector('.ytf-guide-tools + ytd-guide-entry-renderer'), ${PICKS}]`),
    [true, ['false', 'false', 'false']]);
  check('sidebar: no clear button without a choice',
    await tab.evaluate(`document.querySelector('.ytf-guide-clear').hidden`), true);
  await tab.click('a[href="/@alpha"] ~ .ytf-pick');
  await tab.click('a[href="/@gamma"] ~ .ytf-pick');
  check('sidebar: picked channels filter the feed', await tab.evaluate(VISIBLE), ['A1', 'A3', 'G1']);
  check('sidebar: picks are marked, page stays', [await tab.evaluate(PICKS), await tab.evaluate('location.pathname')],
    [['true', 'false', 'true'], '/feed/subscriptions']);
  await tab.shot('sidebar');
  await tab.evaluate(`const s = document.querySelector('.ytf-guide-search'); s.value = 'ga'; s.dispatchEvent(new Event('input'))`);
  check('sidebar: search narrows the list', await tab.evaluate(LISTED), ['Gamma']);
  await sleep(1500);
  check('sidebar: search stays applied', await tab.evaluate(LISTED), ['Gamma']);
  await tab.evaluate(`const s2 = document.querySelector('.ytf-guide-search'); s2.value = ''; s2.dispatchEvent(new Event('input'))`);
  await tab.click('.ytf-guide-clear');
  check('sidebar: clear shows everything again', [await tab.evaluate(VISIBLE), await tab.evaluate(PICKS)],
    [['A1', 'A3', 'B1', 'G1', 'D1'], ['false', 'false', 'false']]);

  // The switch above the feed: only with a choice.
  check('nothing above the videos without a choice',
    await tab.evaluate(`document.querySelectorAll('.ytf-picker').length`), 0);
  await tab.click('a[href="/@beta"] ~ .ytf-pick');
  check('icon switches above the videos, without a second place to pick', await tab.evaluate(
    `[document.querySelector('.ytf-picker').nextElementSibling.id,
      [...document.querySelectorAll('.ytf-picker .ytf-chip')].map(b => b.title + b.textContent),
      document.querySelectorAll('.ytf-picker input').length]`),
    ['contents', ['All channels', 'Only selected channels', 'All but the selected channels'], 0]);
  check('only the chosen channel shows (without its watched video)', await tab.evaluate(VISIBLE), ['B1']);
  check('YouTube\'s own feed is what shows', await tab.evaluate(
    `getComputedStyle(document.querySelector('ytd-rich-grid-renderer > #contents')).display !== 'none'`), true);
  const CHOSEN = `[...document.querySelectorAll('.ytf-chosen li')].map(li =>
    [li.querySelector('.ytf-chosen-name').textContent,
     li.querySelector('img')?.getAttribute('src') || li.querySelector('.ytf-avatar').textContent])`;
  const BETA = ['Beta', 'https://www.youtube.com/avatar/Beta'];
  check('the chosen channels are named beside the switch, with their picture', await tab.evaluate(CHOSEN), [BETA]);
  await tab.click('a[href="/@gamma"] ~ .ytf-pick');
  check('a channel without a picture gets its first letter', await tab.evaluate(CHOSEN), [BETA, ['Gamma', 'G']]);
  await tab.shot('picker-two');
  await tab.click('a[href="/@gamma"] ~ .ytf-pick');
  await tab.evaluate(`document.querySelector('a[href="/@beta"] img').remove()`);
  await sleep(1500);
  check('the picture is kept while the sidebar has not loaded it', await tab.evaluate(CHOSEN), [BETA]);
  await tab.shot('picker');

  // Dark theme: the chips must not be dark on dark.
  const colours = `(() => {
    const light = c => c.match(/[\\d.]+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0) / 3;
    return [...document.querySelectorAll('.ytf-chip-all, .ytf-chip-selected')]
      .map(chip => light(getComputedStyle(chip).color) > 128 ? 'light' : 'dark');
  })()`;
  check('light theme: dark text, pressed chip inverted', await tab.evaluate(colours), ['dark', 'light']);
  await tab.evaluate(`document.documentElement.setAttribute('dark', '')`);
  check('dark theme: light text, pressed chip inverted', await tab.evaluate(colours), ['light', 'dark']);

  await tab.click('.ytf-chip-all');
  check('"All" shows every unwatched video', await tab.evaluate(VISIBLE), ['A1', 'A3', 'B1', 'G1', 'D1']);
  const IDLE = `document.querySelector('.ytf-chosen').classList.contains('ytf-chosen-idle')`;
  check('the names are dimmed while all channels show', await tab.evaluate(IDLE), true);
  await tab.click('.ytf-chip-selected');
  check('"Selected" filters again', await tab.evaluate(VISIBLE), ['B1']);

  // All but the chosen ones.
  const PRESSED = `[...document.querySelectorAll('.ytf-chip')].map(b => b.getAttribute('aria-pressed'))`;
  await tab.click('.ytf-chip-except');
  check('"All but selected" hides the chosen channel', [await tab.evaluate(VISIBLE), await tab.evaluate(PRESSED)],
    [['A1', 'A3', 'G1', 'D1'], ['false', 'false', 'true']]);
  check('its name is struck through', await tab.evaluate(
    `getComputedStyle(document.querySelector('.ytf-chosen-name')).textDecorationLine`), 'line-through');
  await tab.shot('picker-except');
  await tab.goto(subs);
  check('"All but selected" survives a reload', await tab.evaluate(VISIBLE), ['A1', 'A3', 'G1', 'D1']);

  // The "x" beside a chosen channel.
  await tab.click('a[href="/@gamma"] ~ .ytf-pick');
  check('picking in the sidebar keeps "All but selected"', await tab.evaluate(VISIBLE), ['A1', 'A3', 'D1']);
  await tab.click('.ytf-chosen li:nth-child(2) .ytf-chosen-remove');
  check('"x" removes that channel, in the sidebar too',
    [await tab.evaluate(VISIBLE), await tab.evaluate(PICKS)], [['A1', 'A3', 'G1', 'D1'], ['false', 'true', 'false']]);
  await tab.click('a[href="/@gamma"] ~ .ytf-pick');
  await tab.click('.ytf-chip-all');
  await tab.click('.ytf-chosen li:nth-child(2) .ytf-chosen-remove');
  check('"x" while all channels show keeps showing them', [await tab.evaluate(VISIBLE), await tab.evaluate(PRESSED)],
    [['A1', 'A3', 'B1', 'G1', 'D1'], ['true', 'false', 'false']]);
  await tab.click('.ytf-chosen-remove');
  check('"x" on the last channel takes the switch away', [await tab.evaluate(VISIBLE),
    await tab.evaluate(`document.querySelectorAll('.ytf-picker').length`)], [['A1', 'A3', 'B1', 'G1', 'D1'], 0]);
  await tab.click('a[href="/@beta"] ~ .ytf-pick');
  check('picking again starts with only that channel', await tab.evaluate(VISIBLE), ['B1']);
  await tab.goto(subs);
  check('choice survives a reload', await tab.evaluate(VISIBLE), ['B1']);
  check('sidebar shows the saved choice', await tab.evaluate(PICKS), ['false', 'true', 'false']);
  await tab.goto('https://www.youtube.com/@alpha/videos');
  check('choice only applies to Subscriptions', await tab.evaluate(VISIBLE), ['A1', 'A3', 'B1', 'G1', 'D1']);
  check('no switch elsewhere', await tab.evaluate(`document.querySelectorAll('.ytf-picker').length`), 0);

  // Playing a video marks it once it ran far enough (12 s of silence at 2x).
  await tab.goto(`https://www.youtube.com/watch?v=${vid('P1')}`);
  await tab.evaluate(`(() => {
    const rate = 8000, seconds = 12, wav = new Uint8Array(44 + rate * seconds).fill(128);
    const view = new DataView(wav.buffer);
    const tag = (at, s) => [...s].forEach((c, i) => wav[at + i] = c.charCodeAt(0));
    tag(0, 'RIFF'); view.setUint32(4, wav.length - 8, true); tag(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true);
    view.setUint16(34, 8, true); tag(36, 'data'); view.setUint32(40, rate * seconds, true);
    const player = document.createElement('div'); player.id = 'movie_player';
    const video = document.createElement('video');
    video.muted = true; video.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    player.append(video); document.body.append(player);
    video.playbackRate = 2; return video.play();
  })()`);
  await sleep(3000);
  check('not marked early', (await watched()).includes(vid('P1')), false);
  await sleep(6000);
  check('marked after playing past 80 %', (await watched()).includes(vid('P1')), true);

  // The check button also runs the card's own "Hide" in Subscriptions.
  const SENT = `[...window.sentToYouTube].sort()`;
  const TOAST = `document.querySelector('.ytf-toast span')?.textContent`;
  await store('sync', { subsView: { active: false, channels: [] } });
  await tab.goto(subs);
  await sleep(7000);
  check('watched by progress or list: nothing is sent to YouTube', await tab.evaluate(SENT), []);
  await tab.click('#A3 .ytf-watched-btn');
  await sleep(8500);
  check('switch off: the check button only hides here', await tab.evaluate(SENT), []);
  await popup.goto(popupUrl);
  await popup.click('[data-id="detox-watched-button"]');
  await tab.goto(subs);
  await sleep(9000);
  check('switched on: the video marked before is hidden on YouTube', await tab.evaluate(SENT), ['hide-A3']);
  await tab.click('#A1 .ytf-watched-btn');
  await tab.click('.ytf-toast button');
  await sleep(8500);
  check('an undone one is not', await tab.evaluate(SENT), ['hide-A3']);

  await tab.goto('https://www.youtube.com/');
  await tab.click('#D1 .ytf-watched-btn');
  check('elsewhere: says where it gets hidden', await tab.evaluate(TOAST),
    'Marked as watched. Open Subscriptions to hide it on YouTube');
  await sleep(7000);
  check('not on other pages ("Not interested" there)', await tab.evaluate(SENT), []);
  await tab.goto(subs);
  await sleep(7000);
  check('hidden on YouTube once Subscriptions opens', await tab.evaluate(SENT), ['hide-D1']);
  await tab.goto(subs);
  await sleep(7000);
  check('and only once', await tab.evaluate(SENT), []);

  await tab.evaluate(`Object.assign(document.querySelector('#G1'), { data: null, rawProps: null })`);
  await tab.click('#G1 .ytf-watched-btn');
  await sleep(8000);
  check('a card without "Hide": says so', await tab.evaluate(TOAST), 'YouTube could not hide this video');

  // "Also hide played videos on YouTube" covers the other watched videos.
  await popup.goto(popupUrl);
  await popup.click('[data-id="detox-watched-youtube"]');
  check('popup: only the untouched features stay new', await popup.evaluate(NEW_TAGS), ['swap-comments', 'original-titles']);
  await tab.goto(subs);
  await sleep(14000); // six in a row, in a background tab with slowed timers
  check('every watched video is hidden on YouTube', await tab.evaluate(SENT),
    ['hide-A2', 'hide-A3', 'hide-B2', 'hide-D1', 'hide-G1', 'hide-G2']);
  await store('sync', { subsView: { active: true, channels: [{ name: 'Beta', handle: '@beta' }] } });

  // Master switch off: everything back, nothing added.
  await store('sync', { extensionEnabled: false });
  await store('local', { extensionEnabled: false });
  await tab.goto(subs);
  check('extension off: every video, no controls', [await tab.evaluate(VISIBLE),
    await tab.evaluate(`document.querySelectorAll('.ytf-picker, .ytf-watched-btn, .ytf-pick, .ytf-guide-tools').length`)], [ALL, 0]);
  await store('sync', { extensionEnabled: true });
  await store('local', { extensionEnabled: true });
  await sleep(1000);
  check('on again without reload', await tab.evaluate(VISIBLE), ['B1']);

  // "Forget Watched List" empties list and sync copy; the progress bar still counts.
  await popup.goto(popupUrl);
  await popup.evaluate(`window.confirm = () => true; document.getElementById('forget-watched-btn').click()`);
  await sleep(2500);
  check('forgotten, except what YouTube still shows as watched', await watched(), [vid('A2')]);

  await tab.click('#B1 .ytf-watched-btn');
  await sleep(1500);
  await store('sync', { watchedClearedAt: Date.now() + 1000 }); // "Forget" on another device
  await sleep(2500);
  check('forgotten on another device: forgotten here too', await watched(), [vid('A2')]);

  // Original titles. The change of subsView makes the page read the settings again.
  const TITLE = id => `document.querySelector('#${id} a.ytLockupMetadataViewModelTitle').textContent`;
  const titles = (on, subsView) => store('sync',
    { detoxSettings: { hideWatched: true, subsPicker: true, originalTitles: on }, subsView });
  const beta = [{ name: 'Beta', handle: '@beta' }];
  await titles(true, { active: true, channels: beta });
  await tab.goto(subs);
  check('original titles: replaced on the cards that show', await tab.evaluate(TITLE('B1')), 'Original B1');
  check('original titles: none asked for channels that are filtered out',
    asked.filter(id => !id.startsWith('vidB')), []);
  await titles(true, { active: false, channels: [] });
  await sleep(1500);
  check('original titles: asked for once a video comes into view', await tab.evaluate(TITLE('A1')), 'Original A1');
  await tab.evaluate(`document.querySelector('#A1 a.ytLockupMetadataViewModelTitle').textContent = 'Video A1'`);
  await sleep(1200);
  check('original titles: put back when YouTube rewrites one', await tab.evaluate(TITLE('A1')), 'Original A1');
  await tab.evaluate(`(() => { // YouTube reuses cards for other videos
    const a = document.querySelector('#A1 a.ytLockupMetadataViewModelTitle');
    a.setAttribute('href', '/watch?v=${vid('G1')}');
    a.textContent = 'Video G1';
  })()`);
  await sleep(1200);
  check('original titles: a reused card gets the title of its new video', await tab.evaluate(TITLE('A1')), 'Original G1');
  await titles(false, { active: false, channels: beta });
  await sleep(1200);
  check('original titles: off shows YouTube\'s titles again', await tab.evaluate(TITLE('B1')), 'Video B1');
  await titles(true, { active: false, channels: [] });
  await sleep(1200);
  check('original titles: on again replaces them again', await tab.evaluate(TITLE('B1')), 'Original B1');

  // What YouTube leaves of a video it hid ("Video removed") has no link left.
  await store('sync', { subsView: { active: true, channels: [{ handle: '@nameless' }, ...beta] } });
  await sleep(1000);
  check('a saved channel without a name is ignored', await tab.evaluate(VISIBLE), ['B1', 'B2']);
  await tab.evaluate(`document.querySelector('#G1').innerHTML = 'Video removed'`);
  await store('sync', { subsView: { active: false, channels: beta } });
  await sleep(1000);
  const shown = await tab.evaluate(VISIBLE);
  check('a hidden card that lost its video stays hidden', [shown.includes('D1'), shown.includes('G1')], [true, false]);

  // The comments button under a video.
  const COMMENT_BUTTON = `[...document.querySelectorAll('#top-level-buttons-computed > .ytf-comments-btn')].map(b => b.title)`;
  const COMMENTS = `getComputedStyle(document.querySelector('#comments')).display !== 'none'`;
  const save = data => popup.evaluate(`new Promise(done => YTFStore.save(${JSON.stringify(data)}, done))`);
  const load = () => popup.evaluate(`new Promise(done => YTFStore.load(['detoxSettings', 'channelRules'], done))`);
  await popup.goto(popupUrl);
  const kept = await load();
  await tab.goto(`https://www.youtube.com/watch?v=${vid('A1')}`);
  check('comments button: one, offers to hide', await tab.evaluate(COMMENT_BUTTON), ['Hide comments']);
  await tab.click('.ytf-comments-btn');
  check('comments button: hides the comments',
    [await tab.evaluate(COMMENTS), await tab.evaluate(COMMENT_BUTTON), (await load()).detoxSettings.hideComments],
    [false, ['Show comments'], true]);
  await tab.click('.ytf-comments-btn');
  check('comments button: shows them again',
    [await tab.evaluate(COMMENTS), (await load()).detoxSettings.hideComments], [true, false]);
  await save({ channelRules: [{ handle: '@alpha', name: 'Alpha', rules: { hideComments: true } }] });
  await sleep(500);
  await tab.click('.ytf-comments-btn');
  const after = await load();
  check('comments button: changes the rule of the channel, not the general setting',
    [await tab.evaluate(COMMENTS), after.channelRules[0].rules.hideComments, after.detoxSettings.hideComments],
    [true, false, false]);
  await save({ channelRules: [], detoxSettings: { ...kept.detoxSettings, hideComments: true } });
  await sleep(500);
  await tab.evaluate(`document.querySelector('#comments').hidden = true`);
  await sleep(3500); // the next pass over the page
  check('comments button: stays while the comments are hidden by the user',
    await tab.evaluate(COMMENT_BUTTON), ['Show comments']);
  await tab.evaluate(`document.querySelector('#comments').hidden = false`);

  // Comments beside the video in theater mode, with YouTube's columns centered as
  // in a wide window: the video must end before the comments, also after the
  // button hid and showed them.
  const GAP = `Math.round(document.querySelector('#secondary').getBoundingClientRect().left
    - document.querySelector('#full-bleed-container').getBoundingClientRect().right)`;
  await save({ channelRules: [], detoxSettings: { ...kept.detoxSettings, swapComments: true, hideComments: false } });
  await sleep(1000);
  check('theater: the video ends before the comments', await tab.evaluate(GAP), 16);
  await tab.click('.ytf-comments-btn');
  await tab.click('.ytf-comments-btn');
  await sleep(1000);
  check('theater: also after hiding and showing them', await tab.evaluate(GAP), 16);
  await save({ channelRules: kept.channelRules || [], detoxSettings: kept.detoxSettings || {} });

  // Icons, no emojis: in the popup and on the block buttons.
  const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2300}-\u{27BF}\u{2B00}-\u{2BFF}\u{25A0}-\u{25FF}\u{FE0F}]/u.source;
  await popup.goto(popupUrl);
  check('popup: no emojis', await popup.evaluate(`new RegExp(${JSON.stringify(EMOJI)}, 'u').test(document.body.textContent)`), false);
  check('popup: export and import have icons',
    await popup.evaluate(`document.querySelectorAll('#export-settings-btn svg, #import-settings-btn svg').length`), 2);

  // Sync refuses items over 8 KB: a long list of blocked channels must not be
  // lost, and must not keep other settings from being saved.
  const many = Array.from({ length: 200 }, (_, i) => ({ handle: `@filler${i}`, name: `Filler channel ${i}`, addedAt: 1 }));
  many.push({ handle: '@alpha', name: 'Alpha', addedAt: 1 });
  await popup.goto(popupUrl);
  const detox = { hideWatched: true, subsPicker: true, swapComments: true, blockButtons: false };
  await popup.evaluate(`new Promise(done => YTFStore.save(${JSON.stringify(
    { blockedChannels: many, detoxSettings: detox, subsView: { active: false, channels: [] } })}, done))`);
  const LONG = `new Promise(done => YTFStore.load(['blockedChannels', 'detoxSettings'], done))`;
  check('long list: kept', (await popup.evaluate(LONG)).blockedChannels.length, 201);
  check('long list: the other settings still sync', await popup.evaluate(
    `chrome.storage.sync.get('detoxSettings').then(d => d.detoxSettings.swapComments)`), true);
  await tab.goto(subs);
  await sleep(1000);
  check('long list: the page uses it', (await tab.evaluate(VISIBLE)).filter(id => id.startsWith('A')), []);


  // Reloading or updating the extension leaves its script in open tabs.
  await store('sync', { subsView: { active: true, channels: [{ name: 'Beta', handle: '@beta' }] } });
  await tab.goto(subs);
  // The reload below is an update: a higher version of the same extension.
  const manifestFile = path.join(copy, 'manifest.json');
  fs.writeFileSync(manifestFile, fs.readFileSync(manifestFile, 'utf8').replace(/"version": "[\d.]+"/, '"version": "99.0.0"'));
  await popup.goto(popupUrl);
  const STORED = `new Promise(done => YTFStore.load(['blockedChannels', 'detoxSettings', 'sidepanelSettings', 'subsView'], done))`;
  const before = await popup.evaluate(STORED);
  await popup.evaluate(`setTimeout(() => chrome.runtime.reload(), 100)`);
  await sleep(2000);
  await tab.point('#B1 .thumb');
  await tab.evaluate(`document.querySelector('#contents').append(document.querySelector('#B1').cloneNode(true))`);
  await sleep(3500);
  check('after a reload of the extension: its controls leave the open page', await tab.evaluate(
    `document.querySelectorAll('.ytf-picker, .ytf-watched-btn, .ytf-pick, .ytf-guide-tools').length`), 0);

  // After the update the settings are all still there.
  const updated = await openTab();
  const running = async () => {
    await updated.goto(popupUrl);
    return updated.evaluate(`!!globalThis.chrome?.runtime?.getManifest`);
  };
  let back = await running();
  for (let tries = 0; tries < 3 && !back; tries++) { await sleep(1500); back = await running(); }
  if (!back) {
    // Brave leaves a reloaded test extension switched off.
    console.log('SKIP  update: this browser does not bring a reloaded test extension back');
  } else {
    check('update: the new version runs', await updated.evaluate(`chrome.runtime.getManifest().version`), '99.0.0');
    check('update: every setting is kept', await updated.evaluate(STORED), before);
    check('update: what was switched on is not "New"', await updated.evaluate(NEW_TAGS), []);
    await updated.evaluate(`new Promise(done => YTFStore.save({ blockedChannels: [] }, done))`);
    check('list short again: back in sync', await updated.evaluate(
      `chrome.storage.local.get('syncFailed').then(d => d.syncFailed)`), []);
  }

  check('no script errors', errors, []);
} catch (error) {
  failed++;
  console.log('FAIL  ' + error.stack);
} finally {
  proc.kill();
  await sleep(1000);
  for (const dir of [profile, copy]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* still locked */ }
  }
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
