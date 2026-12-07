import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, Linking, Platform } from 'react-native'
import { File, Paths } from 'expo-file-system'
import { requireNativeModule, requireOptionalNativeModule } from 'expo-modules-core'
import * as Sharing from 'expo-sharing'
import { installLink, swarmManifestGateway } from '../lib/catalog'
import { call, checkSwarmManifest, installOnLAN } from './client'

const ios = Platform.OS === 'ios'
const native = ios ? requireOptionalNativeModule('GrocerInstaller') : null
export const canInstall = gateway => !ios || Boolean(native) || Boolean(gateway && gateway !== swarmManifestGateway)

export function useInstaller() {
  const [feedback, setFeedback] = useState(null)
  const [busy, setBusy] = useState(false)
  const [setup, setSetup] = useState(false)
  const locked = useRef(false)
  const pending = useRef(null)
  const foregroundCount = useRef(0)
  const downloaded = useRef(new Set())

  const note = useCallback(message => setFeedback(current => ({ key: current?.key, notice: message })), [])
  const fail = useCallback(message => setFeedback(current => ({ key: current?.key, error: message })), [])
  const progress = (label, percent) => setFeedback(current =>
    current?.label === label && current.percent === percent ? current : { key: current?.key, label, percent })

  const cancel = useCallback(() => {
    pending.current = null
    setSetup(false)
    setFeedback(null)
  }, [])

  const run = useCallback(async (key, label, action) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setFeedback({ key, label })
    setSetup(false)
    pending.current = null
    try { await action() }
    catch (error) { fail(error.message || 'The operation could not be completed.') }
    finally {
      locked.current = false
      setBusy(false)
      setFeedback(current => current?.label ? null : current)
    }
  }, [fail])

  const openSettings = useCallback(() => {
    Linking.openSettings().catch(() => fail('Open Settings from your Home Screen to continue setup.'))
  }, [fail])

  const resume = useCallback(async (offerSettings = false) => {
    const next = pending.current
    if (!next || AppState.currentState !== 'active') return
    let trusted
    try { trusted = await native.hasLocalIdentity() }
    catch (error) {
      if (pending.current === next) { pending.current = null; setSetup(false); fail(error.message) }
      return
    }
    if (next !== pending.current || AppState.currentState !== 'active') return
    if (trusted) await run(next.key, 'Preparing IPA…', next.install)
    else if (offerSettings && !next.prompted) {
      next.prompted = true
      Alert.alert('Finish setup in Settings', 'Install the Grocer profile, then enable full trust in General → About → Certificate Trust Settings.', [
        { text: 'Show steps', style: 'cancel' }, { text: 'Open Settings', onPress: openSettings }
      ])
    }
  }, [fail, openSettings, run])

  useEffect(() => {
    if (!ios) return
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') { foregroundCount.current++; void resume(true) }
    })
    return () => subscription.remove()
  }, [resume])

  async function fetchFile(key, { release, snapshot }) {
    const file = new File(Paths.cache, 'grocer-builds', release.sha256 + (ios ? '.ipa' : '.apk'))
    if (downloaded.current.has(release.sha256) && file.exists) return file
    await call('download', {
      link: 'pear://' + key, digest: release.sha256, platform: release.platform,
      length: snapshot.length, fork: snapshot.fork
    }, bytes => progress('Downloading', Math.min(100, Math.floor(100 * bytes / release.size))))
    downloaded.current.add(release.sha256)
    return file
  }

  async function start(item, resolveChoice) {
    const foreground = foregroundCount.current
    await run(item.key, 'Preparing install…', async () => {
      const choice = await resolveChoice()
      if (!choice) throw new Error('No ' + (ios ? 'iOS' : 'Android') + ' build is available for this app.')
      const { release, snapshot } = choice
      if (!ios) {
        await fetchFile(item.key, choice)
        const result = await requireNativeModule('GrocerInstaller').install(release.sha256, release.appId, release.version, release.build)
        note(result === 'permission' ? 'Allow installs from Grocer in Android settings, then tap Install again.' : 'Installation handed to Android.')
        return
      }
      const gateway = item.gateway || snapshot.iosGateway
      const hosted = gateway === swarmManifestGateway
      if (gateway && !hosted) {
        const confirmed = await new Promise(resolve => Alert.alert('Install ' + release.title + '?',
          'iOS will request the installation manifest from ' + new URL(gateway).host + '.', [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Continue', onPress: () => resolve(true) }
          ]))
        if (confirmed) {
          await Linking.openURL(installLink(gateway, item.key, release.sha256))
          note('Installation handed to iOS.')
        }
        return
      }
      if (!native) throw new Error('Update Grocer to install on this iPhone, or use Save IPA.')
      if (hosted) await checkSwarmManifest(item.key, release.sha256)
      const install = async () => {
        await fetchFile(item.key, choice)
        progress('Installing', 0)
        await installOnLAN(native, release, bytes => progress('Installing', Math.min(100, Math.floor(100 * bytes / release.size))), hosted ? item.key : '')
        note('Finished')
      }
      const ready = await native.prepareLocalInstall()
      if (ready === 'pending') {
        pending.current = { key: item.key, install, prompted: false }
        setSetup(true)
        note('Return to Grocer to continue installing ' + release.title + '.')
      } else if (ready) await install()
    })
    await resume(foreground !== foregroundCount.current)
  }

  function exportIPA(key, choice) {
    return run(key, 'Preparing IPA…', async () => {
      if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is unavailable on this device.')
      const file = await fetchFile(key, choice)
      await Sharing.shareAsync(file.uri, { UTI: 'com.apple.itunes.ipa', mimeType: 'application/octet-stream' })
    })
  }

  return { start, exportIPA, busy, setup, feedback, openSettings, cancel }
}
