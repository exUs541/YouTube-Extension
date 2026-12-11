// node --test tests/lib.test.js
const test = require('node:test');
const assert = require('node:assert');
const Lib = require('../lib.js');

const ID = 'dQw4w9WgXcQ';

test('video id of a card link', () => {
  assert.equal(Lib.videoIdFromHref(`/watch?v=${ID}&t=42s&pp=abc`), ID);
  assert.equal(Lib.videoIdFromHref(`https://www.youtube.com/shorts/${ID}`), ID);
  assert.equal(Lib.videoIdFromHref(`/watch?v=${ID}&list=RD${ID}`), '', 'playlists and mixes are no single video');
  assert.equal(Lib.videoIdFromHref('/@channel'), '');
  assert.equal(Lib.videoIdFromHref('/watch?v=short'), '');
  assert.equal(Lib.videoIdFromHref(null), '');
});

test('video id of the page being played', () => {
  assert.equal(Lib.videoIdFromLocation('/watch', `?v=${ID}&list=PL123`), ID);
  assert.equal(Lib.videoIdFromLocation(`/shorts/${ID}`, ''), ID);
  assert.equal(Lib.videoIdFromLocation('/results', `?v=${ID}`), '');
});

test('width of the progress bar', () => {
  assert.equal(Lib.widthPercent('width: 45%;'), 45);
  assert.equal(Lib.widthPercent('color: red; width:100%'), 100);
  assert.equal(Lib.widthPercent('max-width: 50%'), null);
  assert.equal(Lib.widthPercent(null), null);
});

test('own lists keep watched videos visible', () => {
  ['/feed/history', '/feed/you', '/feed/library', '/feed/playlists', '/playlist']
    .forEach(path => assert.ok(Lib.isOwnCollectionPage(path), path));
  ['/', '/feed/subscriptions', '/watch', '/results', '/@name/videos']
    .forEach(path => assert.ok(!Lib.isOwnCollectionPage(path), path));
});

test('watched ids survive the trip through sync chunks, newest first to stay', () => {
  const ids = Array.from({ length: 25 }, (_, i) => `video${String(i).padStart(6, '0')}`);
  const chunks = Lib.toChunks(ids, 10, 2);
  assert.equal(chunks.length, 2);
  assert.deepEqual(Lib.fromChunks(chunks), ids.slice(5), 'only the newest 20 are synced');
  assert.deepEqual(Lib.fromChunks([undefined, '']), []);
  assert.deepEqual(Lib.mergeIds(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);
});

test('selected channels', () => {
  const selected = [{ name: 'Alpha', handle: '@alpha' }, { name: 'Zwei Köpfe', handle: '/channel/UC123' }];
  assert.ok(Lib.isSelectedChannel(selected, 'Alpha', ''));
  assert.ok(Lib.isSelectedChannel(selected, 'Other name', '@ALPHA'));
  assert.ok(Lib.isSelectedChannel(selected, 'Zwei Köpfe', ''));
  assert.ok(Lib.isSelectedChannel(selected, 'Alpha und 2 weitere', ''), 'videos by several channels');
  assert.ok(!Lib.isSelectedChannel(selected, 'Alphabet', '@alphabet'));
  assert.ok(!Lib.isSelectedChannel(selected, 'Beta', ''));
});

test('search ignores accents and the Turkish dotless i', () => {
  assert.ok(Lib.searchKey('Yılmaz Erdoğan').includes(Lib.searchKey('yilmaz erdogan')));
  assert.ok(Lib.searchKey('Çok Güzel Hareketler').includes(Lib.searchKey('cok guzel')));
  assert.ok(Lib.searchKey('I Love Lifting').includes(Lib.searchKey('i love')));
});

test('same channel by handle or by name', () => {
  assert.ok(Lib.sameChannel({ name: 'A', handle: '@x' }, { name: 'B', handle: '@X' }));
  assert.ok(Lib.sameChannel({ name: 'Tom', handle: '' }, { name: 'tom', handle: '@tom' }));
  assert.ok(!Lib.sameChannel({ name: 'Tom', handle: '' }, { name: 'Tom and Jerry', handle: '' }));
});

test('channel list has one entry per name, sorted', () => {
  const list = Lib.mergeChannels([{ name: 'beta', handle: '@b' }], [{ name: 'Alpha' }, { name: 'Beta', handle: '@x' }]);
  assert.deepEqual(list, [{ name: 'Alpha', handle: '' }, { name: 'beta', handle: '@b' }]);
  const pictured = { name: 'Alpha', handle: '@a', avatar: 'https://example.com/a.jpg' };
  assert.deepEqual(Lib.mergeChannels([pictured], [{ name: 'alpha' }]), [pictured]);
});
