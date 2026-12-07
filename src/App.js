import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, AppState, BackHandler, Image, Linking, Platform, Pressable, ScrollView, StatusBar, Text, TextInput, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { File, Paths } from 'expo-file-system'
import { requireNativeModule, requireOptionalNativeModule } from 'expo-modules-core'
import * as Sharing from 'expo-sharing'
import { installLink, projectKey, swarmManifestGateway } from '../lib/catalog'
import { call, checkSwarmManifest, installOnLAN } from './client'
import styles, { colors } from './styles'

function Button({ children, primary = false, disabled = false, onPress }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, primary && styles.primary, pressed && styles.pressed, disabled && styles.disabled]}>
    <Text style={[styles.buttonText, primary && styles.primaryText]}>{children}</Text>
  </Pressable>
}

function Field({ label, value, onChangeText, url = false, placeholder = undefined, disabled = false }) {
  return <View style={styles.fieldGroup}>
    <Text style={styles.body}>{label}</Text>
    <TextInput accessibilityLabel={label} editable={!disabled} value={value} onChangeText={onChangeText}
      placeholder={placeholder} placeholderTextColor={colors.muted} style={styles.field}
      autoCorrect={false} autoCapitalize={url ? 'none' : 'sentences'} keyboardType={url ? 'url' : 'default'} />
  </View>
}

function InstallProgress({ percent }) {
  return <View style={styles.installProgress} accessible accessibilityRole="progressbar"
    accessibilityLabel="Installing" accessibilityValue={{ min: 0, max: 100, now: percent }}>
    <Text style={styles.body}>Installing</Text>
    <View style={styles.track}><View style={[styles.fill, { width: `${percent}%` }]} /></View>
  </View>
}

const shortKey = key => key.slice(0, 9) + '…' + key.slice(-6)
const displaySize = bytes => (bytes / 1048576).toFixed(1) + ' MB'
const localInstaller = Platform.OS === 'ios' ? requireOptionalNativeModule('GrocerInstaller') : null

function Library() {
  const [projects, setProjects] = useState([])
  const [selected, setSelected] = useState(null)
  const [editing, setEditing] = useState(false)
  const [link, setLink] = useState('')
  const [title, setTitle] = useState('')
  const [gateway, setGateway] = useState('')
  const [catalog, setCatalog] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [transfer, setTransfer] = useState(null)
  const locked = useRef(false)
  const pendingInstall = useRef(null)
  const foregroundCount = useRef(0)
  const downloaded = useRef(new Set())
  const project = projects.find(item => item.key === selected)
  const ios = Platform.OS === 'ios'

  const clearStatus = useCallback(() => {
    pendingInstall.current = null
    setTransfer(null)
    setError('')
    setNotice('')
  }, [])

  const run = useCallback(async (label, action) => {
    if (locked.current) return
    locked.current = true
    clearStatus()
    setBusy(label)
    try { await action() }
    catch (e) { setTransfer(null); setError(e.message || 'The operation could not be completed.') }
    finally { locked.current = false; setBusy('') }
  }, [clearStatus])

  const load = useCallback(() => run('Opening projects…', async () => setProjects(await call('projects'))), [run])
  useEffect(() => { load() }, [load])

  async function readProject(item) {
    setSelected(item.key)
    setEditing(false)
    setCatalog(null)
    const result = await call('catalog', { link: 'pear://' + item.key })
    setCatalog(result)
    if (!item.title) {
      setProjects(await call('save', { link: 'pear://' + item.key, title: result.title, gateway: item.gateway }))
    }
  }

  function edit(item) {
    clearStatus()
    setLink(item ? 'pear://' + item.key : '')
    setTitle(item?.title || '')
    setGateway(item?.gateway || '')
    setEditing(true)
  }

  function save() {
    return run('Opening project…', async () => {
      const key = projectKey(link)
      const updated = await call('save', { link: link.trim(), title, gateway })
      setProjects(updated)
      await readProject(updated.find(p => p.key === key))
    })
  }

  function remove() {
    Alert.alert('Remove project?', 'This removes the project from this device.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => run('Removing project…', async () => {
        setProjects(await call('remove', { link: 'pear://' + project.key }))
        setSelected(null); setCatalog(null); setEditing(false)
      }) }
    ])
  }

  async function fetchFile(release) {
    const file = new File(Paths.cache, 'grocer-builds', release.sha256 + (ios ? '.ipa' : '.apk'))
    if (downloaded.current.has(release.sha256) && file.exists) return file
    await call('download', { link: 'pear://' + project.key, digest: release.sha256, platform: release.platform },
      bytes => setBusy('Downloading · ' + Math.floor(bytes / release.size * 100) + '%'))
    downloaded.current.add(release.sha256)
    return file
  }

  function apk(release) {
    return run('Preparing APK…', async () => {
      await fetchFile(release)
      const outcome = await requireNativeModule('GrocerInstaller').install(release.sha256, release.appId, release.version, release.build)
      setNotice(outcome === 'permission'
        ? 'Allow installs from Grocer in Android settings, then return and tap Install APK again.'
        : 'Installation handed to Android.')
    })
  }

  const openInstallSettings = useCallback(() => {
    Linking.openSettings().catch(() => setError('Open Settings from your Home Screen to continue setup.'))
  }, [])

  const resumeInstall = useCallback(async (offerSettings = false) => {
    const pending = pendingInstall.current
    if (!pending || AppState.currentState !== 'active') return
    let trusted
    try { trusted = await localInstaller.hasLocalIdentity() }
    catch (error) {
      if (pendingInstall.current === pending) {
        clearStatus()
        setError(error.message)
      }
      return
    }
    if (pendingInstall.current !== pending || AppState.currentState !== 'active') return
    if (trusted) {
      await run('Preparing IPA…', pending.install)
    } else if (offerSettings && !pending.prompted) {
      pending.prompted = true
      Alert.alert('Finish setup in Settings', 'From Grocer’s app settings, go back to the main Settings screen.\n\n1. Tap Profile Downloaded → Install.\n2. Go to General → About → Certificate Trust Settings and enable full trust for Grocer.', [
        { text: 'Show steps', style: 'cancel' },
        { text: 'Open Settings', onPress: openInstallSettings }
      ])
    }
  }, [clearStatus, openInstallSettings, run])

  useEffect(() => {
    if (!ios) return
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        foregroundCount.current++
        resumeInstall(true)
      }
    })
    return () => subscription.remove()
  }, [ios, resumeInstall])

  const effectiveGateway = project?.gateway || catalog?.iosGateway
  const hostedManifest = effectiveGateway === swarmManifestGateway
  const needsLocalIPA = !effectiveGateway || hostedManifest
  function installIOS(release) {
    if (needsLocalIPA) {
      const foregroundAtStart = foregroundCount.current
      const install = async () => {
        await fetchFile(release)
        const digest = release.sha256
        setBusy('Installing')
        setTransfer({ digest, percent: 0 })
        await installOnLAN(localInstaller, release, bytes => {
          const percent = Math.floor(100 * bytes / release.size)
          setTransfer(previous => previous?.digest === digest && previous.percent !== percent ? { digest, percent } : previous)
        }, hostedManifest ? project.key : '')
        setTransfer({ digest, percent: 100, finished: true })
      }
      return run(hostedManifest ? 'Checking the install manifest…' : 'Preparing local installation…', async () => {
        if (hostedManifest) await checkSwarmManifest(project.key, release.sha256)
        const ready = await localInstaller.prepareLocalInstall()
        if (ready === 'pending') {
          pendingInstall.current = { install, prompted: false }
          setNotice('Return to Grocer after both steps to continue installing ' + release.title + '.')
        } else if (ready) await install()
      }).then(() => resumeInstall(foregroundCount.current !== foregroundAtStart))
    }
    const host = new URL(effectiveGateway).host
    Alert.alert('Install ' + release.title + '?', 'iOS will request the installation manifest from ' + host + '.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Continue', onPress: () => run('Opening installer…', async () => {
        await Linking.openURL(installLink(effectiveGateway, project.key, release.sha256))
        setNotice('Installation handed to iOS.')
      }) }
    ])
  }

  function exportIPA(release) {
    return run('Preparing IPA…', async () => {
      if (!await Sharing.isAvailableAsync()) throw new Error('File sharing is unavailable on this device.')
      const file = await fetchFile(release)
      await Sharing.shareAsync(file.uri, { UTI: 'com.apple.itunes.ipa', mimeType: 'application/octet-stream' })
    })
  }

  const back = useCallback(() => {
    clearStatus()
    if (editing) setEditing(false)
    else { setSelected(null); setCatalog(null) }
  }, [clearStatus, editing])

  useEffect(() => {
    if (ios) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (locked.current) return true
      if (!editing && !selected) return false
      back()
      return true
    })
    return () => subscription.remove()
  }, [back, ios, editing, selected])

  const releases = catalog?.releases.filter(release => release.platform === Platform.OS) || []
  const setupPending = !!pendingInstall.current
  return <SafeAreaView style={styles.screen}>
    <StatusBar barStyle="light-content" />
    <ScrollView key={setupPending ? 'setup' : 'library'} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.bar}>
        <View style={styles.brand}><Image source={require('../assets/icon.png')} style={styles.logo} /><Text style={styles.brandName}>Grocer</Text></View>
        {!setupPending && (editing || project ? <Button disabled={!!busy} onPress={back}>Back</Button> :
          <Button primary disabled={!!busy} onPress={() => edit(null)}>Add project</Button>)}
      </View>
      {setupPending ? <>
        <Text accessibilityRole="header" style={styles.heading}>Finish iPhone setup</Text>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.title}>1. Install the profile</Text>
          <Text style={styles.body}>On the main Settings screen, tap Profile Downloaded. Select Grocer Local Installation and tap Install.</Text>
        </View>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.title}>2. Enable full trust</Text>
          <Text style={styles.body}>Open Settings → General → About → Certificate Trust Settings.</Text>
          <Text style={styles.body}>Under Enable Full Trust for Root Certificates, turn on the Grocer Local Installation certificate and tap Continue.</Text>
        </View>
        <Text style={styles.meta}>Open Settings takes you to Grocer’s app settings. Go back to the main Settings screen.</Text>
        <Button primary onPress={openInstallSettings}>Open Settings</Button>
        <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>
        <Button onPress={clearStatus}>Cancel installation</Button>
      </> : editing ? <>
        <Text style={styles.heading}>{project ? 'Edit project' : 'Add project'}</Text>
        <Field label="Pear catalog link" placeholder="pear://…" value={link} onChangeText={setLink} disabled={!!busy || !!project} url />
        <Field label="Project name (optional)" value={title} onChangeText={setTitle} disabled={!!busy} />
        {ios && <Field label="iOS gateway override (optional)" placeholder="https://builds.example.com" value={gateway} onChangeText={setGateway} disabled={!!busy} url />}
        <View style={styles.actions}><Button primary disabled={!!busy || !link.trim()} onPress={save}>Save project</Button>
          {project && <Button disabled={!!busy} onPress={remove}>Remove</Button>}</View>
      </> : project ? <>
        <Text style={styles.heading}>{project.title || catalog?.title || shortKey(project.key)}</Text>
        <Text selectable style={styles.meta}>{'pear://' + project.key}</Text>
        <View style={styles.actions}>
          <Button disabled={!!busy} onPress={() => run('Finding releases…', () => readProject(project))}>Refresh builds</Button>
          <Button disabled={!!busy} onPress={() => edit(project)}>Edit project</Button>
        </View>
        {catalog?.cached && <Text style={styles.meta}>Showing the saved catalog. A seeder is needed for new downloads.</Text>}
        {catalog && !releases.length && <Text style={styles.body}>No {ios ? 'iOS' : 'Android'} builds have been staged yet.</Text>}
        {releases.map(release => {
          const progress = transfer?.digest === release.sha256 ? transfer : null
          return <View style={styles.card} key={release.sha256}>
            <Text style={styles.title}>{release.title} · {release.version}</Text>
            <Text style={styles.body}>Build {release.build} · {displaySize(release.size)}</Text>
            <Text selectable style={styles.meta}>{release.appId}</Text>
            {ios && <Text style={styles.meta}>{release.distribution === 'ad-hoc' ? 'Ad Hoc · registered devices' : 'Enterprise · internal distribution'}</Text>}
            {progress && (progress.finished
              ? <Text accessibilityLiveRegion="polite" style={styles.finished}>Finished</Text>
              : <InstallProgress percent={progress.percent} />)}
            {(!progress || progress.finished) && <View style={styles.actions}>{ios ? <>
              {(!needsLocalIPA || !!localInstaller) && <Button primary disabled={!!busy} onPress={() => installIOS(release)}>Install on iOS</Button>}
              <Button disabled={!!busy} onPress={() => exportIPA(release)}>Save IPA</Button>
            </> : <Button primary disabled={!!busy} onPress={() => apk(release)}>Install APK</Button>}</View>}
          </View>
        })}
        {ios && releases.length > 0 && needsLocalIPA && !localInstaller && <Text style={styles.body}>Update Grocer to install from the swarm, or save the IPA for Apple Configurator.</Text>}
      </> : <>
        <Text style={styles.heading}>Projects</Text>
        {!projects.length && !busy && <Text style={styles.body}>Add a project using its signed-build Pear link.</Text>}
        {projects.map(item => <Pressable key={item.key} accessibilityRole="button" disabled={!!busy}
          style={({ pressed }) => [styles.card, pressed && styles.pressed]}
          onPress={() => run('Finding releases…', () => readProject(item))}>
          <Text style={styles.title}>{item.title || shortKey(item.key)}</Text>
          <Text style={styles.meta}>pear://{shortKey(item.key)}</Text>
        </Pressable>)}
      </>}
      {!!busy && !transfer && <View style={styles.status}><ActivityIndicator color={colors.green} /><Text accessibilityLiveRegion="polite" style={styles.body}>{busy}</Text></View>}
      {!!error && <Text accessibilityRole="alert" style={[styles.body, styles.error]}>{error}</Text>}
      {!!error && !selected && !editing && <Button onPress={load}>Reload projects</Button>}
      {!!notice && !setupPending && <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>}
    </ScrollView>
  </SafeAreaView>
}

export default function App() {
  return <SafeAreaProvider><Library /></SafeAreaProvider>
}
