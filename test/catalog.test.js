const test = require('node:test')
const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')
const os = require('node:os')
const fs = require('node:fs/promises')
const path = require('node:path')
const Corestore = require('corestore')
const Hyperdrive = require('hyperdrive')
const Hyperswarm = require('hyperswarm')
const DHT = require('hyperdht')
const createTestnet = require('hyperdht/testnet')
const { projectKey, gatewayBase, parseCatalog, installLink } = require('../lib/catalog')
const { withCatalog } = require('../workers/drive')
const { downloadVerified } = require('../workers/download')
const { pipeline } = require('node:stream/promises')

const payload = Buffer.alloc(260000, 55)
const digest = createHash('sha256').update(payload).digest('hex')
const release = { title: 'Test', version: '1.0', build: '4', appId: 'com.example.test', platform: 'android',
  sha256: digest, size: payload.length, path: '/builds/' + digest + '/app.apk' }
const catalog = { schema: 1, title: 'Test builds', releases: [release] }

test('canonical project links and HTTPS manifest handoff retain a gateway prefix', () => {
  const key = projectKey('pear://' + '01'.repeat(32))
  assert.equal(projectKey('pear://' + key + '/'), key)
  for (const bad of [key, 'pear://' + key + '/other', 'pear://0.1.' + key]) assert.throws(() => projectKey(bad))
  for (const bad of ['http://host', 'https://u:pw@host', 'https://host/#x', 'https://host/?x']) {
    assert.throws(() => gatewayBase(bad, URL))
  }
  const link = new URL(installLink(gatewayBase('https://host/prefix/', URL), key, digest))
  assert.equal(link.searchParams.get('url'), 'https://host/prefix/v1/' + key + '/manifest/' + digest + '.plist')
})

test('catalog rejects unrelated paths, malformed metadata, unknown iOS distribution and duplicate payloads', () => {
  for (const changed of [{ size: -1 }, { path: '/etc/foo' }, { sha256: 'bad' }, { build: 1 },
    { platform: 'ios', path: '/builds/' + digest + '/app.ipa', distribution: 'app-store' }]) {
    assert.throws(() => parseCatalog({ ...catalog, releases: [{ ...release, ...changed }] }, URL))
  }
  assert.throws(() => parseCatalog({ ...catalog, releases: [release, release] }, URL))
})

test('a fresh reader finds a seeder that announces after its first empty lookup', { timeout: 30000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'grocer-late-seed-'))
  const network = await createTestnet(3)
  const seed = new Hyperswarm({ bootstrap: network.bootstrap })
  const dht = new DHT({ bootstrap: network.bootstrap })
  const store = new Corestore(path.join(directory, 'seed'))
  const drive = new Hyperdrive(store)
  t.after(async () => {
    await seed.destroy()
    await drive.close()
    await network.destroy()
    await fs.rm(directory, { recursive: true, force: true })
  })
  await drive.put('/grocer-releases.json', Buffer.from(JSON.stringify(catalog)))
  seed.on('connection', socket => store.replicate(socket))
  const lookup = dht.lookup.bind(dht)
  t.mock.method(dht, 'lookup', (...args) => {
    const query = lookup(...args)
    query.once('end', () => seed.join(drive.discoveryKey))
    return query
  }, { times: 1 })
  const result = await withCatalog(path.join(directory, 'reader'), drive.id, URL, (_, entry) => entry, { dht })
  assert.equal(result.title, 'pear://' + drive.id)
  assert.equal(result.cached, false)
})

test('discover a seed, read successive drive versions, verify a streamed installer and reject damaged data', { timeout: 45000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'grocer-mobile-'))
  const network = await createTestnet(3)
  const seed = new Hyperswarm({ bootstrap: network.bootstrap })
  const store = new Corestore(path.join(directory, 'seed'))
  const drive = new Hyperdrive(store)
  t.after(async () => {
    await seed.destroy()
    await drive.close()
    await network.destroy()
    await fs.rm(directory, { recursive: true, force: true })
  })
  await drive.ready()
  const stage = (file, bytes) => pipeline([bytes], drive.createWriteStream(file, { dedup: true }))
  await stage('/grocer-releases.json', Buffer.from(JSON.stringify(catalog)))
  await stage(release.path, payload)
  assert.equal((await drive.entry(release.path)).value.blob.blockMap, true)
  seed.on('connection', socket => store.replicate(socket))
  await seed.join(drive.discoveryKey).flushed()
  const file = path.join(directory, 'release.apk')
  const visit = (fn, options = {}) => withCatalog(path.join(directory, 'reader'), drive.id, URL, fn, { bootstrap: network.bootstrap }, options)
  await visit(async (snapshot, result, blobs) => {
    assert.equal(result.title, 'pear://' + drive.id)
    await downloadVerified(snapshot, blobs, result.releases[0], file)
  })
  assert.deepEqual(await fs.readFile(file), payload)
  await fs.unlink(file)
  await stage(release.path, Buffer.alloc(payload.length))
  await stage('/grocer-releases.json', Buffer.from(JSON.stringify({ ...catalog, title: 'Updated' })))
  await visit(async (snapshot, result, blobs) => {
    assert.equal(result.title, 'pear://' + drive.id)
    await assert.rejects(downloadVerified(snapshot, blobs, result.releases[0], file), /SHA-256/)
  })
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  await assert.rejects(fs.stat(file + '.partial'), { code: 'ENOENT' })
  const checkLegacy = (_, result) => {
    assert.equal(result.history.length, 1)
    assert.equal(result.history[0].releases[0].sha256, digest)
    assert.ok(result.history[0].length < result.length)
  }
  await visit(checkLegacy, { history: true })
  await seed.destroy()
  await visit(async (snapshot, result) => {
    assert.equal(result.title, 'pear://' + drive.id)
    assert.equal(result.cached, true)
    checkLegacy(snapshot, result)
  }, { history: true })
})

test('pinned app metadata and release history are read without downloading installers', { timeout: 45000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'grocer-history-'))
  const network = await createTestnet(3)
  const seed = new Hyperswarm({ bootstrap: network.bootstrap })
  const store = new Corestore(path.join(directory, 'seed'))
  const reader = new Corestore(path.join(directory, 'reader'))
  const drive = new Hyperdrive(store)
  t.after(async () => {
    await seed.destroy()
    await Promise.all([reader.close(), drive.close()])
    await network.destroy()
    await fs.rm(directory, { recursive: true, force: true })
  })
  const config = { bootstrap: network.bootstrap }
  const put = (path, data) => drive.put(path, Buffer.from(JSON.stringify(data)))
  await drive.put(release.path, payload)
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WM9nGQAAAAASUVORK5CYII=', 'base64')
  await drive.put('/assets/icon.png', image)
  await put('/package.json', { productName: 'First App', name: 'first-app', version: '1.0', icon: './assets/icon.png' })
  await put('/grocer-releases.json', catalog)
  const previous = { fork: drive.core.fork, length: drive.version }
  const second = { ...release, version: '2.0', build: '5' }
  await put('/package.json', { name: 'second-app', version: '2.0' })
  await put('/grocer-releases.json', { ...catalog, previous, releases: [second] })
  seed.on('connection', socket => store.replicate(socket))
  await seed.join(drive.discoveryKey).flushed()
  const read = options => withCatalog(reader, drive.id, URL, async (snapshot, result, blobs) => {
    const blob = (await snapshot.entry(release.path)).value.blob
    assert.equal(await blobs.core.has(blob.blockOffset), false)
    return result
  }, config, options)
  const events = []
  const result = await read({ history: true, knownLengths: [previous], onVersion: row => events.push(row.length) })
  assert.equal(result.title, 'second-app')
  assert.equal(result.length, drive.version)
  assert.deepEqual(result.history.map(row => [row.length, row.version, row.releases[0].build]), [[previous.length, '1.0', '4']])
  assert.deepEqual(events, [previous.length])
  const old = await read(previous)
  assert.equal(old.title, 'First App')
  assert.equal(old.icon, 'data:image/png;base64,' + image.toString('base64'))
  assert.equal(old.fork, previous.fork)
  await assert.rejects(read({ ...previous, fork: previous.fork + 1 }), /version is unavailable/)
  // A package-only drive can be browsed, including revisions recorded before this device connected.
  await drive.del('/grocer-releases.json')
  await put('/package.json', { productName: 'Source App', version: '3.0' })
  const source = await read({ history: true })
  assert.equal(source.title, 'Source App')
  assert.deepEqual(source.releases, [])
  assert.equal(source.history[0].version, '2.0')
  await put('/grocer-releases.json', { schema: 99 })
  await assert.rejects(read({}), /signed-build catalog/)
})
