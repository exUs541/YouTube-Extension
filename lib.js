// Pure helpers without DOM or chrome.* access, shared by the content scripts and
// the tests in tests/.
(function (root) {
  const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

  // Video id of a link on a video card; '' for anything that is not one video.
  function videoIdFromHref(href) {
    if (!href) return '';
    let url;
    try { url = new URL(href, 'https://www.youtube.com'); } catch (e) { return ''; }

    let id = '';
    if (url.pathname === '/watch') {
      // Playlists and mixes link to their first video: having seen that video
      // does not mean the whole list was watched.
      if (url.searchParams.has('list')) return '';
      id = url.searchParams.get('v') || '';
    } else {
      const m = url.pathname.match(/^\/shorts\/([^/]+)/);
      if (m) id = m[1];
    }
    return VIDEO_ID_RE.test(id) ? id : '';
  }

  // Video being played on this page (also inside a playlist).
  function videoIdFromLocation(pathname, search) {
    const shorts = pathname.match(/^\/shorts\/([^/]+)/);
    const id = shorts ? shorts[1]
      : pathname === '/watch' ? new URLSearchParams(search).get('v') || '' : '';
    return VIDEO_ID_RE.test(id) ? id : '';
  }

  // "width: 45%;" → 45
  function widthPercent(style) {
    const m = /(?:^|;)\s*width\s*:\s*([\d.]+)%/.exec(style || '');
    return m ? parseFloat(m[1]) : null;
  }

  // The user's own lists: nothing is hidden there for being watched.
  function isOwnCollectionPage(pathname) {
    return /^\/(playlist|feed\/(history|library|you|playlists))(\/|$)/.test(pathname);
  }

  // Union that keeps the order of `first` and appends what only `second` has.
  function mergeIds(first, second) {
    return [...new Set([...(first || []), ...(second || [])])];
  }

  // Sync storage is small: keep the newest ids, packed into fixed-size strings.
  function toChunks(ids, perChunk, maxChunks) {
    const newest = ids.slice(-perChunk * maxChunks);
    const chunks = [];
    for (let i = 0; i < newest.length; i += perChunk) {
      chunks.push(newest.slice(i, i + perChunk).join(''));
    }
    return chunks;
  }

  function fromChunks(chunks) {
    return (chunks || []).flatMap(chunk => (chunk || '').match(/.{11}/g) || []);
  }

  function normalize(text) {
    if (!text) return '';
    let value = String(text);
    try { value = decodeURIComponent(value); } catch (e) { /* keep as is */ }
    return value.toLocaleLowerCase('tr-TR').trim();
  }

  // For search fields: "yilmaz" finds "Yılmaz", "cok" finds "Çok".
  function searchKey(text) {
    return normalize(text).normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i');
  }

  // Two entries of channel lists (sidebar, picker, saved choice).
  function sameChannel(a, b) {
    const handle = normalize(a.handle);
    return (!!handle && handle === normalize(b.handle)) || normalize(a.name) === normalize(b.name);
  }

  // Is the card's channel one of the selected ones? A card of a video by several
  // channels reads "A and B" or "A and 2 more": the first name counts.
  function isSelectedChannel(selected, name, handle) {
    const cardName = normalize(name);
    const cardHandle = normalize(handle);
    return (selected || []).some(channel => {
      const n = normalize(channel.name);
      const h = normalize(channel.handle);
      if (h && cardHandle && h === cardHandle) return true;
      if (!n || !cardName) return false;
      return cardName === n || [' and ', ' und ', ' & ', ', '].some(sep => cardName.startsWith(n + sep));
    });
  }

  // One entry per channel name; entries of earlier lists win.
  function mergeChannels(...lists) {
    const byName = new Map();
    lists.forEach(list => (list || []).forEach(({ name, handle, avatar }) => {
      const key = normalize(name);
      if (key && !byName.has(key)) byName.set(key, { name, handle: handle || '', ...(avatar && { avatar }) });
    }));
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  const api = {
    videoIdFromHref, videoIdFromLocation, widthPercent, isOwnCollectionPage,
    mergeIds, toChunks, fromChunks, normalize, searchKey, sameChannel, isSelectedChannel, mergeChannels,
  };
  root.YTFLib = api;
  if (typeof module !== 'undefined') module.exports = api;
})(globalThis);
