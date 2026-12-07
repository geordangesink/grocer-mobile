const fs = require('fs')
const path = require('path')
const URLType = require('bare-url')
const FramedStream = require('framed-stream')
const b4a = require('b4a')
const { label, projectKey, gatewayBase } = require('../lib/catalog')
const { withCatalog } = require('./drive')
const { downloadVerified } = require('./download')

const [documents, cache] = Bare.argv
const library = path.join(documents, 'grocer-projects.json')
const packages = path.join(cache, 'grocer-builds')
const pipe = new FramedStream(BareKit.IPC)
let active = null
let installer = null
let startingInstall = Promise.resolve()
let projects = []
let mutations = Promise.resolve()

const ready = (async () => {
  await fs.promises.mkdir(packages, { recursive: true })
  try { projects = JSON.parse(await fs.promises.readFile(library, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
})()
ready.catch(() => {})

function send(message) {
  pipe.write(b4a.from(JSON.stringify(message)))
}

async function changeProjects(method, input) {
  const key = projectKey(input.link)
  let next = projects.filter(project => project.key !== key)
  if (method === 'save') {
    const title = input.title?.trim() || ''
    if (title && !label(title)) throw new Error('Enter a project name of up to 256 characters.')
    const project = { key, title, gateway: gatewayBase(input.gateway?.trim(), URLType) }
    next = projects.some(entry => entry.key === key)
      ? projects.map(entry => entry.key === key ? project : entry)
      : [...projects, project]
  }
  const tmp = library + '.tmp'
  await fs.promises.writeFile(tmp, JSON.stringify(next), { mode: 0o600 })
  await fs.promises.rename(tmp, library)
  projects = next
  return next
}

async function readReleases(id, method, input) {
  if (active) throw new Error('A project is already loading.')
  const key = projectKey(input.link)
  if (!projects.some(project => project.key === key)) throw new Error('Add this project first.')
  active = id
  try {
    return await withCatalog(path.join(cache, 'grocer-drives'), key, URLType, async (snapshot, catalog, blobs) => {
      if (method === 'catalog') return catalog
      const release = catalog.releases.find(item => item.sha256 === input.digest && item.platform === input.platform)
      if (!release) throw new Error('This release is no longer listed. Refresh the project.')
      const file = release.sha256 + (release.platform === 'android' ? '.apk' : '.ipa')
      await downloadVerified(snapshot, blobs, release, path.join(packages, file), bytes => send({ id, bytes }))
      return file
    })
  } finally { active = null }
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
    if (method === 'projects') value = projects
    else if (method === 'save' || method === 'remove') {
      const next = mutations.then(() => changeProjects(method, input))
      mutations = next.then(() => {}, () => {})
      value = await next
    } else if (method === 'catalog' || method === 'download') value = await readReleases(id, method, input)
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
