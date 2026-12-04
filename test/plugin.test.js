import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMagnet } from '../src/magnet.js';
import { parseKnaben, parseTorrentsCSV } from '../src/providers.js';
import * as plugin from '../index.js';

const hash = 'a'.repeat(40);
const magnet = `magnet:?xt=urn:btih:${hash}&dn=Sample%20File`;
const storage = new Map();
const operations = [];
globalThis.host = {
  storage: { get: (key) => structuredClone(storage.get(key)), set: (key, value) => storage.set(key, structuredClone(value)) },
  setting: () => 'all', capabilities: { torrent: true },
  torrent: async (options) => { operations.push(options); return { id: 'engine-id', state: 'metadata', files: [], magnet }; },
};

test('magnet validation accepts hex/base32/v2 and rejects malformed input', () => {
  assert.equal(parseMagnet(magnet).id, hash);
  assert.equal(parseMagnet('magnet:?xt=urn:btih:' + 'A'.repeat(32)).id, '0'.repeat(40));
  assert.equal(parseMagnet('magnet:?xt=urn:btmh:1220' + 'a'.repeat(64)).id.length, 64);
  assert.equal(parseMagnet('magnet:?xt=urn:btih:broken'), null);
  assert.equal(parseMagnet('magnet:?xt=%XX'), null);
  assert.equal(parseMagnet('https://example.org'), null);
});

test('provider parsing uses real response fields and skips invalid hashes', () => {
  const item = parseKnaben({ hits: [{ title: 'Sample', hash, bytes: 1024, seeders: 5, categoryId: [3000000] }] })[0];
  assert.equal(item.resourceType, 'video'); assert.equal(item.size, 1024); assert.equal(item.seeders, 5);
  assert.equal(parseTorrentsCSV({ torrents: [{ name: 'Sample', infohash: hash, size_bytes: 2048, seeders: 2 }] })[0].size, 2048);
  assert.equal(parseKnaben({ hits: [{ title: 'Invalid', hash: 'broken' }] }).length, 0);
  assert.throws(() => parseKnaben({ error: 'blocked' }), /返回格式/);
});

test('direct magnet search only records metadata; favorites survive later catalog changes', async () => {
  storage.clear(); operations.length = 0;
  const result = await plugin.search({ query: magnet });
  assert.equal(result.tracks[0].resourceUrl, magnet);
  assert.equal(operations.length, 0);
  plugin.like({ id: hash, on: true });
  storage.set('catalog', {});
  assert.equal(plugin.liked().tracks[0].id, hash);
  assert.equal(plugin.isLiked({ ids: [hash, 'missing'] })[hash], true);
  plugin.like({ id: hash, on: false });
  assert.equal(plugin.liked().tracks.length, 0);
});

test('inspect does not start payload and later status uses the engine task ID', async () => {
  operations.length = 0;
  await plugin.search({ query: magnet });
  await plugin.resourceAction({ id: hash, action: 'inspect' });
  await plugin.resourceAction({ id: hash, action: 'status' });
  await plugin.resourceAction({ id: hash, action: 'start' });
  assert.deepEqual(operations.map((item) => item.action), ['inspect', 'status', 'start']);
  assert.equal(operations[1].id, 'engine-id');
  await assert.rejects(plugin.resourceAction({ id: hash, action: 'deleteFiles' }), /不支持/);
});

test('a file download sends its index and pause all is one engine operation', async () => {
  operations.length = 0;
  await plugin.search({ query: magnet });
  await assert.rejects(plugin.resourceAction({ id: hash, action: 'startFile', fileIndex: 2 }), /升级山海/);
  assert.equal(operations.length, 0);
  host.capabilities.torrentFileSelection = true;
  try {
    await plugin.resourceAction({ id: hash, action: 'startFile', fileIndex: 2 });
    await plugin.resourceAction({ id: `resource-file:${hash}:3`, action: 'start' });
    await plugin.pauseResourceDownloads();
    assert.deepEqual(operations, [{ action: 'start', magnet, index: 2 }, { action: 'start', magnet, index: 3 }, { action: 'pauseAll' }]);
  } finally { delete host.capabilities.torrentFileSelection; }
});

test('partial media stays passive until playback asks for the selected native file', async () => {
  const original = host.torrent;
  storage.clear(); operations.length = 0;
  await plugin.search({ query: magnet });
  host.capabilities.torrentStreaming = true;
  host.torrent = async input => {
    operations.push(input);
    if (input.action === 'stream') return { url: 'http://127.0.0.1:9876/_mbbt/token/media.mkv' };
    return { id: 'native-id', state: 'downloading', files: [
      { index: 2, name: 'sample.mkv', size: 1024, downloaded: 32, streamable: true },
      { index: 3, name: 'readme.txt', size: 24, downloaded: 0, streamable: true },
      { index: 4, name: 'completed.flac', size: 32, downloaded: 32, path: '/test/music.flac', streamable: true },
    ] };
  };
  try {
    const result = await plugin.resourceLibrary({ action: 'playFile', resourceId: hash, fileIndex: 2 });
    assert.deepEqual(result.queue.map(track => track.resourceFileIndex), [2, 4]);
    assert.deepEqual(operations.map(op => op.action), ['inspect']);
    const video = await plugin.video({ id: result.playable.id });
    assert.match(video.url, /_mbbt/);
    assert.deepEqual(operations.at(-1), { action: 'stream', id: 'native-id', index: 2 });
    assert.equal((await plugin.stream({ id: result.queue[1].id })).url, 'file:///test/music.flac');
    assert.equal(operations.filter(operation => operation.action === 'stream').length, 1);
    delete host.capabilities.torrentStreaming;
    await assert.rejects(plugin.video({ id: result.playable.id }), /尚未下载完成/);
  } finally {
    delete host.capabilities.torrentStreaming;
    host.torrent = original;
  }
});

test('search aggregates deduplicated sources and pages a stable snapshot', async () => {
  const previous = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (url) => {
    requests++;
    return { ok: true, json: async () => url.includes('knaben') ? { hits: Array.from({ length: 25 }, (_, i) => ({ title: `Item ${i}`, hash: i.toString(16).padStart(40, '0'), seeders: i })) }
      : { torrents: [{ name: 'duplicate', infohash: '0'.repeat(40), seeders: 0 }] } };
  };
  try {
    const first = await plugin.search({ query: 'sample' });
    const next = await plugin.search({ query: 'sample', offset: first.nextOffset });
    assert.equal(first.tracks.length, 20); assert.equal(first.more, true);
    assert.equal(next.tracks.length, 5); assert.equal(next.more, false);
    assert.equal(new Set([...first.tracks, ...next.tracks].map((item) => item.id)).size, 25);
    assert.equal(requests, 2);
  } finally { globalThis.fetch = previous; }
});

test('a failed search source preserves the other and all failures remain visible', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.includes('knaben')) throw new Error('offline');
    return { ok: true, json: async () => ({ torrents: [{ name: 'Sample', infohash: hash }] }) };
  };
  try {
    assert.equal((await plugin.search({ query: 'one source' })).tracks.length, 1);
    globalThis.fetch = async () => { throw new Error('offline'); };
    await assert.rejects(plugin.search({ query: 'all offline' }), /资源搜索失败/);
  } finally { globalThis.fetch = previous; }
});


test('removing a task uses the engine identifier and preserves favorites and catalog', async () => {
  const original = host.torrent;
  try {
    await plugin.search({ query: magnet });
    plugin.like({ id: hash, on: true });
    await plugin.resourceAction({ id: hash, action: 'inspect' });
    host.torrent = async options => { assert.deepEqual(options, { action: 'remove', id: 'engine-id' }); return { removed: true }; };
    const removed = await plugin.resourceAction({ id: hash, action: 'remove' });
    assert.equal(removed.state, 'removed'); assert.deepEqual(removed.files, []);
    assert.equal(storage.get('engineIds')[hash], undefined);
    assert.equal(plugin.isLiked({ ids: [hash] })[hash], true);
    assert.equal((await plugin.search({ query: magnet })).tracks[0].id, hash);
  } finally { host.torrent = original; }
});


test('metadata updates names, mixed files and saved copies without starting payload or rewriting unchanged snapshots', async () => {
  storage.clear(); operations.length = 0;
  const original = host.torrent, set = host.storage.set;
  const bare = `magnet:?xt=urn:btih:${hash}`;
  let writes = 0;
  host.storage.set = (key, value) => { writes++; set(key, value); };
  try {
    const initial = await plugin.search({ query: bare });
    assert.match(initial.tracks[0].name, /正在解析/);
    plugin.like({ id: hash, on: true });
    await plugin.resourceLibrary({ action: 'createFolder', name: '保存的目录', resourceId: hash });
    const task = { id: 'native-id', name: '真实资源合集', magnet: bare, state: 'ready', size: 300,
      files: [{ index: 0, name: '视频.mkv', size: 200, downloaded: 0 }, { index: 1, name: '音乐.flac', size: 100, downloaded: 0 }] };
    host.torrent = async options => { operations.push(options); return options.action === 'list' ? [task] : task; };
    const resolved = await plugin.resourceAction({ id: hash, action: 'inspect' });
    assert.equal(resolved.name, task.name);
    assert.deepEqual(resolved.files.map(file => file.mediaType), ['video', 'music']);
    assert.equal((await plugin.search({ query: bare })).tracks[0].name, task.name);
    const snapshot = await plugin.resourceLibrary();
    assert.equal(snapshot.favorites[0].name, task.name);
    assert.equal(snapshot.folders[0].resources[0].name, task.name);
    assert.equal(snapshot.searchHistory[0].label, task.name);
    assert.equal(snapshot.favorites[0].resourceType, 'mixed');
    await plugin.resourceLibrary({ action: 'downloads' });
    writes = 0;
    await plugin.resourceLibrary({ action: 'downloads' });
    assert.equal(writes, 0, 'unchanged polling must not rewrite storage');
    storage.set('catalog', {});
    assert.equal(plugin.liked().tracks[0].name, task.name);
    assert.equal((await plugin.resourceLibrary()).folders[0].resources[0].name, task.name);
    assert.ok(operations.every(operation => ['inspect', 'list'].includes(operation.action)));
  } finally { host.torrent = original; host.storage.set = set; }
});

test('slow metadata gives non-blocking feedback and keeps favorite/retry available', async () => {
  const original = host.torrent;
  try {
    await plugin.search({ query: magnet });
    let seconds = 19;
    host.torrent = async () => ({ id: 'engine-id', state: 'metadata', metadataWaitSeconds: seconds, files: [], magnet });
    assert.equal((await plugin.resourceAction({ id: hash, action: 'inspect' })).message, '');
    seconds = 20;
    assert.match((await plugin.resourceAction({ id: hash, action: 'status' })).message, /暂未获取到名称和文件列表，仍在尝试/);
    plugin.like({ id: hash, on: true });
    assert.equal(plugin.isLiked({ ids: [hash] })[hash], true);
    assert.match((await plugin.resourceAction({ id: hash, action: 'inspect' })).message, /仍在尝试/);
    const waiting = await host.torrent();
    host.torrent = async ({ action }) => action === 'list' ? [waiting] : waiting;
    const entries = (await plugin.resourceLibrary({ action: 'downloads' })).downloads;
    assert.match(entries[0].state.message, /仍在尝试/);
    host.torrent = async () => ({ id: 'engine-id', state: 'ready', name: 'Fixture', files: [{ index: 0, name: 'Fixture.mp4', size: 10, downloaded: 0 }] });
    assert.equal((await plugin.resourceAction({ id: hash, action: 'status' })).message, '');
  } finally { host.torrent = original; }
});

test('existing local files are reported as restoring and checking before complete', async () => {
  const original = host.torrent;
  try {
    await plugin.search({ query: magnet });
    host.torrent = async () => ({ id: 'engine-id', state: 'restoring', localBytes: 1500000000, metadataWaitSeconds: 21, files: [], magnet });
    const state = await plugin.resourceAction({ id: hash, action: 'inspect' });
    assert.equal(state.state, 'restoring'); assert.equal(state.localBytes, 1500000000);
    assert.match(state.message, /已发现本地文件/);
    host.torrent = async () => ({ id: 'engine-id', state: 'checking', checkProgress: .4, files: [], magnet });
    assert.equal((await plugin.resourceAction({ id: hash, action: 'status' })).checkProgress, .4);
  } finally { host.torrent = original; }
});
