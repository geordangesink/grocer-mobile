const Corestore = require('corestore')
const Hyperdrive = require('hyperdrive')
const Hyperswarm = require('hyperswarm')
const ids = require('hypercore-id-encoding')
const b4a = require('b4a')
const { MAX_CATALOG, parseCatalog } = require('../lib/catalog')

async function withCatalog(directory, key, URLType, visit, network) {
  const store = new Corestore(directory)
  const drive = new Hyperdrive(store, ids.decode(key))
  const swarm = new Hyperswarm(network)
  try {
    await drive.ready()
    swarm.on('connection', socket => {
      socket.on('error', () => {})
      store.replicate(socket)
    })
    const discovery = swarm.join(drive.discoveryKey, { server: false, client: true })
    const hasSnapshot = drive.core.length > 0
    if (hasSnapshot) {
      const done = drive.findingPeers()
      swarm.flush().then(done, done)
      let timer
      try {
        await Promise.race([drive.update(), new Promise(resolve => { timer = setTimeout(resolve, 5000) })])
      } finally {
        clearTimeout(timer)
        done()
      }
    } else {
      const retry = setInterval(() => discovery.refresh().catch(() => {}), 3000)
      try {
        await drive.core.get(0, { wait: true, timeout: 25000 })
      } catch (error) {
        if (error.code !== 'REQUEST_TIMEOUT') throw error
        throw new Error('No seeder responded. Start the project seeder and retry.')
      } finally {
        clearInterval(retry)
      }
    }
    const snapshot = drive.checkout(drive.version)
    let blobs
    try {
      const entry = await snapshot.entry('/grocer-releases.json', { timeout: 25000 })
      const blob = entry?.value.blob
      if (!blob || blob.byteLength < 1 || blob.byteLength > MAX_CATALOG) {
        throw new Error('No signed-build catalog found. Check the link and that a device is seeding it.')
      }
      blobs = (await snapshot.getBlobs()).session({ timeout: 25000 })
      const length = await blobs.getByteLength(blob)
      if (length < 1 || length > MAX_CATALOG) throw new Error('The signed-build catalog is too large or empty.')
      const parts = []
      let size = 0
      for await (const chunk of blobs.createReadStream(blob, { timeout: 25000 })) {
        size += chunk.length
        if (size > length) throw new Error('The signed-build catalog exceeds its advertised size.')
        parts.push(chunk)
      }
      if (size !== length) throw new Error('The signed-build catalog is incomplete.')
      const catalog = parseCatalog(JSON.parse(b4a.toString(b4a.concat(parts))), URLType)
      catalog.cached = hasSnapshot && swarm.connections.size === 0
      return await visit(snapshot, catalog, blobs)
    } finally {
      if (blobs) await blobs.core.close()
      await snapshot.close()
    }
  } finally {
    await Promise.allSettled([swarm.destroy(), drive.close()])
  }
}

module.exports = { withCatalog }
