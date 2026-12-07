import { StyleSheet } from 'react-native'

export const colors = {
  bg: '#101310', panel: '#191d19', text: '#edf0e9', muted: '#a4ada2',
  line: '#343b32', green: '#c4e7a5', ink: '#162111', error: '#ffb9ab'
}

export default StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { width: '100%', maxWidth: 680, alignSelf: 'center', paddingHorizontal: 22, paddingBottom: 48, gap: 16 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 18 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  logo: { width: 32, height: 32, borderRadius: 8 },
  brandName: { color: colors.text, fontSize: 17, fontWeight: '600' },
  heading: { color: colors.text, fontSize: 34, fontWeight: '600', letterSpacing: -1.2, marginTop: 10 },
  title: { color: colors.text, fontSize: 17, fontWeight: '600' },
  body: { color: colors.muted, fontSize: 15, lineHeight: 22 },
  meta: { color: colors.muted, fontSize: 13, lineHeight: 19 },
  card: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.line, padding: 17, borderRadius: 15, gap: 7 },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, borderColor: colors.line },
  primary: { backgroundColor: colors.green, borderColor: colors.green },
  buttonText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  primaryText: { color: colors.ink },
  field: { minHeight: 48, color: colors.text, backgroundColor: colors.panel, borderColor: colors.line, borderWidth: 1, borderRadius: 10, fontSize: 16, paddingHorizontal: 13 },
  fieldGroup: { gap: 7 },
  error: { color: colors.error },
  pressed: { opacity: 0.65 },
  disabled: { opacity: 0.45 },
  installProgress: { minHeight: 44, justifyContent: 'center', gap: 7, marginTop: 4 },
  track: { height: 4, backgroundColor: colors.line, borderRadius: 2, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: colors.green, borderRadius: 2 },
  finished: { color: colors.green, fontSize: 15, lineHeight: 22 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 9 }
})
