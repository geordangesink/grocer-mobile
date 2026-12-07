import { Worklet } from 'react-native-bare-kit'
import { AppState } from 'react-native'
import { Paths } from 'expo-file-system'
import b4a from 'b4a'
import FramedStream from 'framed-stream'
import bundle from './worker.bundle.js'
import { manifestURL, swarmManifestGateway } from '../lib/catalog'

let worklet
let pipe
let serial = 0
let installSession
const waiting = new Map()

class CatalogWorklet extends Worklet {
  update(state = AppState.currentState) {
    if (state === 'background' && installSession) return
    super.update(state)
  }
}

function finishInstall(session) {
  if (!installSession || session !== installSession.id) return
  const { native, expiration } = installSession
  installSession = null
  expiration.remove()
  native.endLocalInstall(session).catch(() => {})
  worklet?.update()
}

function directory(uri) {
  if (!uri.startsWith('file:///')) throw new Error('The app storage directory is unavailable.')
  return decodeURIComponent(uri.slice('file://'.length))
}

function start() {
  if (worklet) return
  const next = new CatalogWorklet()
  next.start('/catalog.bundle', bundle, [directory(Paths.document.uri), directory(Paths.cache.uri)])
  worklet = next
  const stream = new FramedStream(next.IPC)
  pipe = stream
  stream.on('data', frame => {
    const { id, bytes, row, value, error, closedInstall } = JSON.parse(b4a.toString(frame))
    if (closedInstall !== undefined) { finishInstall(closedInstall); return }
    const entry = waiting.get(id)
    if (!entry) return
    if (typeof bytes === 'number') { entry.progress?.(bytes); return }
    if (row) { entry.progress?.(row); return }
    waiting.delete(id)
    if (error) entry.reject(new Error(error))
    else entry.resolve(value)
  })
  const disconnected = () => {
    if (pipe !== stream) return
    pipe = null
    worklet = null
    if (installSession) finishInstall(installSession.id)
    for (const entry of waiting.values()) entry.reject(new Error('The catalog service stopped. Try again.'))
    waiting.clear()
    next.terminate()
  }
  stream.on('error', disconnected)
  stream.on('close', disconnected)
}

export function call(method, input = {}, progress) {
  start()
  return new Promise((resolve, reject) => {
    const id = ++serial
    waiting.set(id, { resolve, reject, progress })
    try { pipe.write(b4a.from(JSON.stringify({ id, method, input }))) }
    catch (error) { waiting.delete(id); reject(error) }
  })
}

export async function checkSwarmManifest(key, digest) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15000)
  let response
  try {
    response = await fetch(manifestURL(swarmManifestGateway, key, digest), { method: 'HEAD', signal: controller.signal })
  } catch {
    throw new Error('Could not reach the install manifest gateway. Check your internet connection and try again.')
  } finally { clearTimeout(timeout) }
  if (response.status === 404) throw new Error('This build has no published install manifest yet. Ask the publisher to register the release or use Save IPA.')
  if (response.status !== 204) throw new Error('The install manifest gateway is unavailable. Try again later.')
}

export async function installOnLAN(native, release, onProgress, catalogKey = '') {
  const identity = await native.installIdentity()
  const hosted = Boolean(catalogKey)
  const { session, manifestURL, packageURL } = await call('startInstall', { release, identity, hosted })
  const stop = () => call('stopInstall', { session }).catch(() => {})
  const expiration = native.addListener('onLocalInstallExpired', event => {
    if (event.session === session) stop()
  })
  installSession = { id: session, native, expiration }
  const transfer = call('waitForInstallTransfer', { session }, onProgress).catch(() => false)
  try {
    if (hosted) await native.openSwarmInstallManifest(session, packageURL, catalogKey, release.sha256)
    else await native.openInstallManifest(session, manifestURL)
    if (!await transfer) throw new Error('Transfer interrupted. Tap Install on iOS to retry.')
  } catch (error) {
    await stop()
    throw error
  }
}
