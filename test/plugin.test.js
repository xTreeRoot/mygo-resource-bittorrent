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
