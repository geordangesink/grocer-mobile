const fs = require('fs')
const path = require('path')
const URLType = require('bare-url')
const FramedStream = require('framed-stream')
const b4a = require('b4a')
const Corestore = require('corestore')
const { projectKey } = require('../lib/catalog')
const ProjectLibrary = require('./library')
const { withCatalog } = require('./drive')
const { downloadVerified } = require('./download')

const [documents, cache] = Bare.argv
const library = new ProjectLibrary(path.join(documents, 'grocer-projects.json'), URLType)
const packages = path.join(cache, 'grocer-builds')
const pipe = new FramedStream(BareKit.IPC)
let rootStore
let downloading = false
let installer = null
let startingInstall = Promise.resolve()
const ready = Promise.all([library.open(), fs.promises.mkdir(packages, { recursive: true })])
ready.catch(() => {})

function send(message) {
  pipe.write(b4a.from(JSON.stringify(message)))
}

async function openStore() {
  const instance = rootStore || (rootStore = new Corestore(path.join(cache, 'grocer-drives')))
  try { await instance.ready(); return instance }
  catch (error) {
    if (rootStore === instance) rootStore = null
    throw error
  }
}

async function readReleases(id, method, input) {
  const key = projectKey(input.link)
  const member = library.members.get(key)
  if (!member) throw new Error('Add this app first.')
  if (method === 'savedHistory') return library.history(key)
  const store = await openStore()
  if (method === 'download') {
    if (downloading) throw new Error('An installer is already downloading.')
    downloading = true
    try {
      return await withCatalog(store, key, URLType, async (snapshot, catalog, blobs) => {
        const release = catalog.releases.find(item => item.sha256 === input.digest && item.platform === input.platform)
        if (!release) throw new Error('This build is unavailable at the selected drive version.')
        const file = release.sha256 + (release.platform === 'android' ? '.apk' : '.ipa')
        await downloadVerified(snapshot, blobs, release, path.join(packages, file), bytes => send({ id, bytes }))
        return file
      }, undefined, { length: input.length, fork: input.fork })
    } finally { downloading = false }
  }
  const history = method === 'history'
  return withCatalog(store, key, URLType, async (_, catalog) => {
    await library.remember(key, member, catalog, catalog.history)
    return history ? catalog.history : catalog
  }, undefined, {
    history,
    knownLengths: history ? library.history(key).map(({ length, fork }) => ({ length, fork })) : [],
    onVersion: row => send({ id, row })
  })
}

async function startInstall(id, { release, identity, hosted = false }) {
  if (release?.platform !== 'ios' || !/^[a-f0-9]{64}$/.test(release.sha256)) {
    throw new Error('Choose a verified iOS build.')
  }
  if (installer) await (await installer.server).stop()
  const { startInstaller } = require('./lan-installer')
  const server = startInstaller({
    host: identity.host, cert: identity.cert, key: identity.key, release, hosted,
    file: path.join(packages, release.sha256 + '.ipa'),
    onStop() {
      if (installer?.id === id) installer = null
      send({ closedInstall: id })
    }
  })
  installer = { id, server }
  try {
    const { packageURL, manifestURL } = await server
    return hosted ? { session: id, packageURL } : { session: id, manifestURL }
  } catch (error) {
    if (installer?.id === id) installer = null
    throw error
  }
}

pipe.on('data', async raw => {
  const { id, method, input = {} } = JSON.parse(b4a.toString(raw))
  try {
    await ready
    let value
    if (method === 'projects') value = library.list()
    else if (method === 'save' || method === 'remove') value = await library.edit(method, input)
    else if (['catalog', 'history', 'savedHistory', 'download'].includes(method)) value = await readReleases(id, method, input)
    else if (method === 'startInstall') {
      const next = startingInstall.then(() => startInstall(id, input))
      startingInstall = next.then(() => {}, () => {})
      value = await next
    }
    else if (method === 'waitForInstallTransfer' || method === 'waitForInstallManifest' || method === 'waitForInstallPackage' || method === 'stopInstall') {
      const server = installer && installer.id === input.session ? await installer.server : null
      if (method === 'stopInstall') value = await server?.stop()
      else if (method === 'waitForInstallTransfer') value = await server?.waitForTransfer(bytes => send({ id, bytes })) || false
      else if (method === 'waitForInstallPackage') value = await server?.waitForPackage() || false
      else value = await server?.waitForManifest() || false
    } else throw new Error('Unknown catalog request.')
    send({ id, value })
  } catch (error) { send({ id, error: error.message || 'The project could not be opened.' }) }
})
