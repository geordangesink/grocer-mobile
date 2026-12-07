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
  assert.equal(result.title, catalog.title)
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
  const visit = fn => withCatalog(path.join(directory, 'reader'), drive.id, URL, fn, { bootstrap: network.bootstrap })
  await visit(async (snapshot, result, blobs) => {
    assert.equal(result.title, catalog.title)
    await downloadVerified(snapshot, blobs, result.releases[0], file)
  })
  assert.deepEqual(await fs.readFile(file), payload)
  await fs.unlink(file)
  await stage(release.path, Buffer.alloc(payload.length))
  await stage('/grocer-releases.json', Buffer.from(JSON.stringify({ ...catalog, title: 'Updated' })))
  await visit(async (snapshot, result, blobs) => {
    assert.equal(result.title, 'Updated')
    await assert.rejects(downloadVerified(snapshot, blobs, result.releases[0], file), /SHA-256/)
  })
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  await assert.rejects(fs.stat(file + '.partial'), { code: 'ENOENT' })
  await seed.destroy()
  await visit(async (_, result) => {
    assert.equal(result.title, 'Updated')
    assert.equal(result.cached, true)
  })
})
