import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Alert, BackHandler, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StatusBar, Text, TextInput, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { useHistory, useLibrary, versionChoices } from './useLibrary'
import { canInstall, useInstaller } from './useInstaller'
import styles, { colors } from './styles'

const ios = Platform.OS === 'ios'
const platformName = ios ? 'iOS' : 'Android'
const appName = item => item.summary?.title || 'pear://' + item.key
const latestBuild = summary => summary?.releases.find(release => release.platform === Platform.OS)
const sizeLabel = size => (size / 1048576).toFixed(1) + ' MB'

function Button({ children, onPress, disabled = false, primary = false, label = undefined }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, primary && styles.primary, disabled && styles.disabled, pressed && styles.pressed]}>
    <Text style={[styles.buttonText, primary && styles.primaryText]}>{children}</Text>
  </Pressable>
}

function AppIcon({ item, large = false }) {
  const uri = item.summary?.icon
  const [failed, setFailed] = useState('')
  const frame = large ? styles.largeIcon : styles.appIcon
  if (uri && uri !== failed) return <Image accessible={false} source={{ uri }} style={frame} onError={() => setFailed(uri)} />
  const name = appName(item)
  return <View style={[frame, styles.iconFallback]} accessible={false}>
    {name.startsWith('pear://') ? <View style={styles.gridIcon}>{[0, 1, 2, 3].map(n => <View key={n} style={styles.gridDot} />)}</View>
      : <Text style={[styles.initial, large && styles.largeInitial]}>{name.trim().charAt(0).toUpperCase()}</Text>}
  </View>
}

function Feedback({ value }) {
  if (!value) return null
  if (value.error) return <Text accessibilityRole="alert" style={styles.error}>{value.error}</Text>
  if (value.notice) return <Text accessibilityLiveRegion="polite" style={value.notice === 'Finished' ? styles.finished : styles.body}>{value.notice}</Text>
  if (Number.isFinite(value.percent)) return <View style={styles.progress} accessible accessibilityRole="progressbar"
    accessibilityLabel={value.label} accessibilityValue={{ min: 0, max: 100, now: value.percent }}>
    <Text style={styles.meta}>{value.label} · {value.percent}%</Text>
    <View style={styles.track}><View style={[styles.fill, { width: `${value.percent}%` }]} /></View>
  </View>
  return <View style={styles.inline}><ActivityIndicator color={colors.green} size="small" /><Text accessibilityLiveRegion="polite" style={styles.meta}>{value.label}</Text></View>
}

function Editor({ mode, item, onClose, onSave, onRemove }) {
  const adding = mode === 'add'
  const [value, setValue] = useState(adding ? '' : item.gateway || '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const title = adding ? 'Add app' : 'App settings'
  async function submit() {
    if (savingRef.current || (adding && !value.trim())) return
    savingRef.current = true
    setSaving(true)
    setError('')
    try { await onSave(value.trim()); onClose() }
    catch (error) { setError(error.message); setSaving(false) }
    finally { savingRef.current = false }
  }
  return <Modal visible transparent animationType="fade" onRequestClose={() => !saving && onClose()}>
    <KeyboardAvoidingView behavior={ios ? 'padding' : 'height'} style={styles.backdrop}>
      <Pressable accessible={false} style={styles.scrim} disabled={saving} onPress={onClose} />
      <View accessibilityViewIsModal style={styles.dialog}>
        <Text accessibilityRole="header" style={styles.dialogTitle}>{title}</Text>
        {(adding || ios) && <View style={styles.fieldGroup}>
          <Text style={styles.body}>{adding ? 'Pear link' : 'iOS gateway override'}</Text>
          <TextInput autoFocus={adding} editable={!saving} accessibilityLabel={adding ? 'Pear link' : 'iOS gateway override'}
            placeholder={adding ? 'pear://…' : 'Use the published gateway'} value={value}
            onChangeText={text => { setValue(text); setError('') }} onSubmitEditing={submit}
            style={styles.field} autoCapitalize="none" autoCorrect={false} keyboardType="url" returnKeyType="done"
            placeholderTextColor={colors.muted} selectionColor={colors.green} />
        </View>}
        {!adding && <><Text selectable style={styles.key}>{'pear://' + item.key}</Text>
          <Pressable accessibilityRole="button" disabled={saving} style={styles.textButton} onPress={onRemove}><Text style={styles.remove}>Remove app</Text></Pressable></>}
        {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        <View style={styles.dialogActions}>
          <Button disabled={saving} onPress={onClose}>{adding || ios ? 'Cancel' : 'Done'}</Button>
          {(adding || ios) && <Button primary disabled={saving || (adding && !value.trim())} onPress={submit}>{saving ? 'Saving…' : adding ? 'Add app' : 'Save'}</Button>}
        </View>
      </View>
    </KeyboardAvoidingView>
  </Modal>
}

function Setup({ installer }) {
  return <>
    <Text accessibilityRole="header" style={styles.heading}>Finish iPhone setup</Text>
    <View style={styles.panel}>
      <Text style={styles.title}>1. Install the profile</Text>
      <Text style={styles.body}>Open Settings and tap Profile Downloaded. Select Grocer Local Installation and tap Install.</Text>
    </View>
    <View style={styles.panel}>
      <Text style={styles.title}>2. Enable full trust</Text>
      <Text style={styles.body}>Open General → About → Certificate Trust Settings. Enable full trust for Grocer Local Installation and tap Continue.</Text>
    </View>
    <Text style={styles.meta}>Open Settings takes you to Grocer’s app settings. Go back to the main Settings screen.</Text>
    <Button primary onPress={installer.openSettings}>Open Settings</Button>
    <Feedback value={installer.feedback} />
    <Button onPress={installer.cancel}>Cancel installation</Button>
  </>
}

function Library() {
  const library = useLibrary()
  const installer = useInstaller()
  const [selected, setSelected] = useState(null)
  const [selectedVersion, setSelectedVersion] = useState('')
  const [editor, setEditor] = useState('')
  const [refreshNumber, setRefreshNumber] = useState(0)
  const [removing, setRemoving] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const project = library.projects.find(item => item.key === selected)
  const history = useHistory(selected, refreshNumber)
  const choices = useMemo(() => versionChoices(project?.summary, history?.rows, Platform.OS), [project?.summary, history?.rows])
  const choice = choices.find(entry => entry.id === selectedVersion) || choices[0]
  const release = choice?.release
  const busy = installer.busy || removing
  const { setup, cancel } = installer

  function open(item) {
    setSelected(item.key)
    setSelectedVersion('')
    setExpanded(false)
    void library.refresh(item.key).catch(() => {})
  }

  function refresh() {
    setRefreshNumber(number => number + 1)
    void library.refresh(selected).catch(() => {})
  }

  function remove() {
    Alert.alert('Remove ' + appName(project) + '?', 'This removes the app from your Grocer library on this device.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: async () => {
        setRemoving(true)
        setEditor('')
        try { await library.remove(project.key); setSelected(null) }
        catch (error) { Alert.alert('Could not remove app', error.message) }
        finally { setRemoving(false) }
      } }
    ])
  }

  useEffect(() => {
    if (ios) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (busy) return true
      if (setup) { cancel(); return true }
      if (!selected) return false
      setSelected(null)
      return true
    })
    return () => subscription.remove()
  }, [busy, setup, cancel, selected])

  const homeInstall = item => installer.start(item, async () => {
    const snapshot = item.summary || await library.refresh(item.key)
    const release = latestBuild(snapshot)
    return release && { snapshot, release }
  })

  return <SafeAreaView style={styles.screen}>
    <StatusBar barStyle="light-content" />
    <ScrollView key={installer.setup ? 'setup' : selected || 'library'} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.bar}>
        {project && !installer.setup
          ? <Pressable accessibilityRole="button" accessibilityLabel="Back to apps" disabled={busy} onPress={() => setSelected(null)} style={styles.back}>
            <Text style={styles.backArrow}>‹</Text><Text style={styles.backText}>Apps</Text></Pressable>
          : <View style={styles.brand}><Image accessible={false} source={require('../assets/icon.png')} style={styles.logo} /><Text style={styles.brandName}>Grocer</Text></View>}
        {!installer.setup && (project ? <Button disabled={busy} onPress={() => setEditor('settings')}>Settings</Button>
          : <Pressable accessibilityRole="button" accessibilityLabel="Add app" disabled={busy || !library.ready}
            style={({ pressed }) => [styles.addButton, pressed && styles.pressed]} onPress={() => setEditor('add')}>
            <View style={styles.plusHorizontal} /><View style={styles.plusVertical} /></Pressable>)}
      </View>

      {installer.setup ? <Setup installer={installer} /> : project ? <>
        <View style={styles.detailHeading}>
          <AppIcon item={project} large />
          <View style={styles.grow}><Text accessibilityRole="header" style={styles.appHeading} numberOfLines={3}>{appName(project)}</Text>
            {project.summary && choice && choice.snapshot.length !== project.summary.length && <Text style={styles.meta}>Current drive length {project.summary.length}</Text>}</View>
        </View>
        <Text selectable style={styles.key}>{'pear://' + project.key}</Text>
        {project.summary?.cached && <Text style={styles.meta}>Showing the saved drive. A seeder is needed for new downloads.</Text>}
        {library.sync[selected]?.error && <Text accessibilityRole="alert" style={styles.error}>{library.sync[selected].error}</Text>}
        {choice ? <View style={styles.panel}>
          <Text accessibilityRole="header" style={styles.versionHeading}>{release?.version || choice.snapshot.version ? 'Version ' + (release?.version || choice.snapshot.version) : 'App version unavailable'}</Text>
          {release ? <>
            <Text style={styles.body}>Build {release.build} · {sizeLabel(release.size)}</Text>
            <Text selectable style={styles.meta}>{release.appId}</Text>
            {ios && <Text style={styles.meta}>{release.distribution === 'ad-hoc' ? 'Ad Hoc · Registered devices' : 'Enterprise · Internal distribution'}</Text>}
          </> : <Text style={styles.body}>No {platformName} build is available for this version.</Text>}
          <Text style={styles.meta}>Hyperdrive length {choice.snapshot.length}</Text>
          {release && <View style={styles.actions}>
            {canInstall(project.gateway || choice.snapshot.iosGateway) &&
              <Button primary disabled={busy} onPress={() => installer.start(project, () => choice)}>Install</Button>}
            {ios && <Button disabled={busy} onPress={() => installer.exportIPA(project.key, choice)}>Save IPA</Button>}
          </View>}
        </View> : project.summary && <Text style={styles.body}>No {platformName} builds are available.</Text>}
        {installer.feedback?.key === selected && <Feedback value={installer.feedback} />}
        {choices.length > 0 && <View style={styles.history}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.historyHeader} onPress={() => setExpanded(!expanded)}>
            <Text style={styles.title}>Versions</Text>
            <Text style={styles.historyToggle}>{expanded ? 'Hide' : 'Show'}</Text>
          </Pressable>
          {expanded && choices.map(entry => {
            const build = entry.release
            const active = entry.id === choice?.id
            const manifestVersion = build && latestBuild(entry.snapshot)?.sha256 === build.sha256 && entry.snapshot.version
            return <Pressable key={entry.id} accessibilityRole="radio" accessibilityState={{ selected: active, disabled: busy }}
              disabled={busy} onPress={() => setSelectedVersion(entry.id)}
              style={({ pressed }) => [styles.versionRow, pressed && styles.pressed]}>
              <View style={styles.grow}><Text style={styles.versionText}>{build ? build.version + ' · Build ' + build.build : entry.snapshot.version || 'Version unavailable'}</Text>
                <Text style={styles.meta}>{manifestVersion && manifestVersion !== build.version ? 'Package ' + manifestVersion + ' · ' : ''}Hyperdrive length {entry.snapshot.length}</Text></View>
              <View style={[styles.radio, active && styles.radioSelected]}>{active && <View style={styles.radioDot} />}</View>
            </Pressable>
          })}
        </View>}
        {(history?.loading || library.sync[selected]?.loading) && <View style={styles.inline}><ActivityIndicator size="small" color={colors.green} /><Text style={styles.meta}>Checking versions…</Text></View>}
        {!!history?.error && history.error !== library.sync[selected]?.error && <Text style={styles.meta}>{history.error}</Text>}
        <View style={styles.actions}><Button disabled={busy || library.sync[selected]?.loading || history?.loading} onPress={refresh}>Refresh builds</Button></View>
      </> : <>
        <Text accessibilityRole="header" style={styles.heading}>Apps</Text>
        {!library.ready && <ActivityIndicator color={colors.green} />}
        {!!library.loadError && <><Text accessibilityRole="alert" style={styles.error}>{library.loadError}</Text><Button onPress={library.load}>Retry</Button></>}
        {library.ready && !library.loadError && !library.projects.length && <Text style={styles.body}>Tap + to add an app with its Pear link.</Text>}
        <View>{library.projects.map(item => {
          const build = latestBuild(item.summary)
          const version = build?.version || item.summary?.version
          const feedback = installer.feedback?.key === item.key && installer.feedback
          const available = !item.summary || Boolean(build && canInstall(item.gateway || item.summary.iosGateway))
          return <View key={item.key} style={styles.libraryRow}>
            <View style={styles.row}>
              <Pressable accessibilityRole="button" accessibilityLabel={'View ' + appName(item)}
                accessibilityValue={item.summary ? { text: [version && 'Version ' + version, 'Hyperdrive length ' + item.summary.length].filter(Boolean).join(', ') } : undefined}
                disabled={busy} onPress={() => open(item)}
                style={({ pressed }) => [styles.appTarget, pressed && styles.pressed]}>
                <AppIcon item={item} />
                <View style={styles.grow}>
                  <Text style={styles.title} numberOfLines={2}>{appName(item)}</Text>
                  {version && <Text style={styles.rowVersion}>Version {version}</Text>}
                  <Text style={styles.meta}>{item.summary ? 'Hyperdrive length ' + item.summary.length
                    : library.sync[item.key]?.error ? 'Drive unavailable' : 'Checking drive…'}</Text>
                </View>
              </Pressable>
              <Button primary label={'Install ' + appName(item)} disabled={busy || !available} onPress={() => homeInstall(item)}>Install</Button>
            </View>
            {!!feedback && <Feedback value={feedback} />}
          </View>
        })}</View>
      </>}
    </ScrollView>
    {!!editor && <Editor mode={editor} item={project} onClose={() => setEditor('')} onRemove={remove}
      onSave={editor === 'add' ? library.add : value => library.saveGateway(selected, value)} />}
  </SafeAreaView>
}

export default function App() {
  return <SafeAreaProvider><Library /></SafeAreaProvider>
}
