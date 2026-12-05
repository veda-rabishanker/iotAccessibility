import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputInstance, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BraillePad } from '@/components/braille-pad';
import { Icon, type IconName } from '@/components/icon';
import { BackButton } from '@/components/strider-ui';
import { colors, primaryGradient, screenGlow, spacing, type } from '@/constants/strider-theme';
import { useSpeechInput } from '@/hooks/use-speech-input';
import { getCurrentLocation } from '@/lib/obstacle-map/hooks';
import type { LatLng } from '@/lib/obstacle-map/types';
import { distanceLabel, searchPlaces, TYPE_PAUSE_MS, type Place } from '@/lib/routing/place-search';

type Method = 'keyboard' | 'voice' | 'braille';
const METHODS: { id: Method; label: string; icon: IconName }[] = [
  { id: 'keyboard', label: 'Keyboard', icon: 'keyboard' },
  { id: 'voice', label: 'Voice', icon: 'mic' },
  { id: 'braille', label: 'Braille', icon: 'braille' },
];

/** Saved routes keep their fixed start and end (src/lib/obstacle-map/placeholder-routes.ts). */
const SAVED = [
  { name: 'Home to Class', detail: '12 walks' },
  { name: 'Home to Bus stop', detail: '8 walks' },
];

type Search =
  | { kind: 'idle' }
  | { kind: 'searching' }
  | { kind: 'done'; places: Place[] }
  | { kind: 'no-location' }
  | { kind: 'error' };

export default function NavigateScreen() {
  const { mode: modeParam } = useLocalSearchParams<{ mode?: string | string[] }>();
  const mode = (Array.isArray(modeParam) ? modeParam[0] : modeParam) || 'general';
  const [query, setQuery] = useState('');
  const [method, setMethod] = useState<Method>('keyboard');
  const [here, setHere] = useState<LatLng | null | 'none'>(null);
  const [search, setSearch] = useState<Search>({ kind: 'idle' });
  const inputRef = useRef<TextInputInstance>(null);
  // Speech fills the field as it is recognised; the search below follows.
  const voice = useSpeechInput(setQuery);

  // Where the walker is, once, to search near them.
  useEffect(() => {
    void getCurrentLocation()
      .then((fix) => setHere(fix ? fix.location : 'none'))
      .catch(() => setHere('none'));
  }, []);

  // Search as you type (or speak, or braille), after a short pause.
  const term = query.trim();
  useEffect(() => {
    if (term.length < 2 || here === null || here === 'none') return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearch({ kind: 'searching' });
      searchPlaces(term, here, controller.signal)
        .then((places) => {
          setSearch({ kind: 'done', places });
          AccessibilityInfo.announceForAccessibility(places.length ? `${places.length} places found.` : 'No places found.');
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearch({ kind: 'error' });
        });
    }, TYPE_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, here]);

  const choose = (m: Method) => {
    setMethod(m);
    if (m === 'keyboard') {
      voice.cancel();
      inputRef.current?.focus();
    } else {
      inputRef.current?.blur();
      if (m === 'voice') void voice.start();
      else voice.cancel();
    }
  };

  // A build without the speech recogniser: offer the keyboard's own dictation microphone.
  const startDictation = () => {
    inputRef.current?.focus();
    AccessibilityInfo.announceForAccessibility('Tap the microphone on the keyboard to speak.');
  };

  const openPlace = (p: Place) => {
    router.push({ pathname: '/route-ready', params: { mode, destination: p.name, lat: String(p.location.lat), lng: String(p.location.lng) } } as never);
  };
  const openSaved = (name: string) => {
    router.push({ pathname: '/route-ready', params: { mode, destination: name } } as never);
  };

  const showResults = term.length >= 2;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <BackButton fallback="/home" />
        <Animated.Text entering={FadeInDown.duration(350)} accessibilityRole="header" allowFontScaling style={styles.title}>
          Where to?
        </Animated.Text>

        <Animated.View entering={FadeInDown.delay(60).duration(350)} style={styles.field}>
          <Icon name="search" size={22} color={colors.primary} />
          <TextInput
            ref={inputRef}
            accessibilityLabel="Destination"
            accessibilityHint="Type a place. Matching places are listed below."
            allowFontScaling
            autoCapitalize="words"
            autoCorrect={false}
            onChangeText={setQuery}
            onFocus={() => setMethod('keyboard')}
            placeholder="Search for a place"
            placeholderTextColor={colors.textSecondary}
            returnKeyType="search"
            showSoftInputOnFocus={method === 'keyboard'}
            style={styles.input}
            value={query}
          />
          {query ? (
            <Pressable accessibilityLabel="Clear" accessibilityRole="button" hitSlop={10} onPress={() => setQuery('')} style={styles.clear}>
              <Icon name="x" size={18} color={colors.text} />
            </Pressable>
          ) : null}
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(120).duration(350)} accessibilityRole="radiogroup" accessibilityLabel="Input method" style={styles.methods}>
          {METHODS.map((m) => {
            const on = m.id === method;
            return (
              <Pressable
                key={m.id}
                accessibilityLabel={m.label}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                onPress={() => choose(m.id)}
                style={({ pressed }) => [styles.method, on && styles.methodOn, pressed && styles.pressed]}>
                <Icon name={m.icon} size={20} color={on ? colors.ink : colors.primary} />
                <Text
                  adjustsFontSizeToFit
                  allowFontScaling
                  maxFontSizeMultiplier={1.4}
                  minimumFontScale={0.6}
                  numberOfLines={1}
                  style={[styles.methodText, on && styles.ink]}>
                  {m.label}
                </Text>
              </Pressable>
            );
          })}
        </Animated.View>

        {method === 'voice' ? <VoicePanel state={voice.state} transcript={voice.transcript} onStart={voice.start} onStop={voice.stop} onDictate={startDictation} /> : null}
        {method === 'braille' ? <BraillePad text={query} onChange={setQuery} /> : null}

        <Animated.View layout={LinearTransition.duration(220)} style={styles.listBlock}>
          <Text accessibilityRole="header" allowFontScaling style={styles.section}>
            {showResults ? 'Places' : 'Saved routes'}
          </Text>
          {showResults ? (
            <Results search={here === 'none' ? { kind: 'no-location' } : search} onOpen={openPlace} />
          ) : (
            SAVED.map((r, i) => (
              <Row key={r.name} index={i} icon="pin" title={r.name} detail={r.detail} onPress={() => openSaved(r.name)} />
            ))
          )}
        </Animated.View>
      </ScrollView>
    </SafeAreaView>
  );
}

function Results({ search, onOpen }: { search: Search; onOpen: (p: Place) => void }) {
  if (search.kind === 'searching' || search.kind === 'idle') {
    return (
      <View accessible accessibilityLabel="Searching" style={styles.note}>
        <ActivityIndicator color={colors.primary} />
        <Text allowFontScaling style={styles.noteText}>
          Searching…
        </Text>
      </View>
    );
  }
  if (search.kind === 'no-location') return <Note text="Turn on location to search for places near you." />;
  if (search.kind === 'error') return <Note text="Search isn't reachable. Check the internet connection." />;
  if (search.places.length === 0) return <Note text="No places found. Try another name." />;
  return (
    <>
      {search.places.map((p, i) => (
        <Row
          key={`${p.name}-${p.location.lat}`}
          index={i}
          icon="pin"
          title={p.name}
          detail={[distanceLabel(p.distanceM), p.address].filter(Boolean).join(' · ')}
          onPress={() => onOpen(p)}
        />
      ))}
    </>
  );
}

function Row({ index, icon, title, detail, onPress }: { index: number; icon: IconName; title: string; detail: string; onPress: () => void }) {
  return (
    <Animated.View entering={FadeInDown.delay(40 * index).duration(300)}>
      <Pressable
        accessibilityHint="Shows walking routes to this place."
        accessibilityLabel={`${title}. ${detail}.`}
        accessibilityRole="button"
        onPress={onPress}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
        <View style={styles.tile}>
          <Icon name={icon} size={22} color={colors.primary} />
        </View>
        <View style={styles.rowCopy}>
          <Text allowFontScaling numberOfLines={2} style={styles.rowTitle}>
            {title}
          </Text>
          {detail ? (
            <Text allowFontScaling numberOfLines={1} style={styles.rowDetail}>
              {detail}
            </Text>
          ) : null}
        </View>
        <Icon name="chev" size={22} color={colors.textSecondary} />
      </Pressable>
    </Animated.View>
  );
}

function Note({ text }: { text: string }) {
  return (
    <Animated.View entering={FadeIn} style={styles.note}>
      <Icon name="info" size={20} color={colors.textSecondary} />
      <Text allowFontScaling style={styles.noteText}>
        {text}
      </Text>
    </Animated.View>
  );
}

const VOICE_TEXT: Record<string, string> = {
  idle: 'Not listening',
  listening: 'Listening…',
  heard: 'Heard you',
  'no-speech': "Didn't catch that",
  denied: 'Microphone is off',
  error: 'Speech isn’t working',
  unavailable: 'Use the keyboard microphone',
};

function VoicePanel({
  state,
  transcript,
  onStart,
  onStop,
  onDictate,
}: {
  state: string;
  transcript: string;
  onStart: () => void;
  onStop: () => void;
  onDictate: () => void;
}) {
  const listening = state === 'listening';
  return (
    <Animated.View entering={FadeIn.duration(250)} style={styles.voice}>
      <View style={styles.voiceRow}>
        <View style={[styles.micRing, listening && styles.micRingOn]}>
          <Icon name={state === 'heard' ? 'check' : 'mic'} size={26} color={colors.primary} />
        </View>
        <View style={styles.voiceCopy}>
          <Text accessibilityLiveRegion="polite" allowFontScaling style={styles.voiceTitle}>
            {VOICE_TEXT[state] ?? 'Not listening'}
          </Text>
          {transcript ? (
            <Text allowFontScaling numberOfLines={1} style={styles.transcript}>
              “{transcript}”
            </Text>
          ) : null}
        </View>
        {listening ? <Bars /> : null}
      </View>
      {state === 'denied' ? (
        <Text allowFontScaling style={styles.noteText}>
          Allow the microphone for Strider in Settings, or use the keyboard or braille.
        </Text>
      ) : state === 'unavailable' ? (
        <>
          <Text allowFontScaling style={styles.noteText}>
            Speech needs the latest app build. Until then, the keyboard can take dictation.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Use keyboard dictation"
            accessibilityHint="Opens the keyboard. Tap its microphone to speak."
            onPress={onDictate}
            style={({ pressed }) => [styles.voiceButton, styles.voiceButtonPrimary, pressed && styles.pressed]}>
            <Icon name="keyboard" size={20} color={colors.ink} />
            <Text allowFontScaling style={[styles.voiceButtonText, styles.ink]}>
              Use keyboard dictation
            </Text>
          </Pressable>
        </>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={listening ? 'Stop listening' : state === 'heard' ? 'Listen again' : 'Start listening'}
          onPress={listening ? onStop : onStart}
          style={({ pressed }) => [styles.voiceButton, !listening && state !== 'heard' && styles.voiceButtonPrimary, pressed && styles.pressed]}>
          <Icon name={listening ? 'stop' : 'mic'} size={20} color={!listening && state !== 'heard' ? colors.ink : colors.text} />
          <Text allowFontScaling style={[styles.voiceButtonText, !listening && state !== 'heard' && styles.ink]}>
            {listening ? 'Stop listening' : state === 'heard' ? 'Listen again' : 'Start listening'}
          </Text>
        </Pressable>
      )}
    </Animated.View>
  );
}

/** Sound bars while listening. */
function Bars() {
  return (
    <View accessibilityElementsHidden style={styles.bars}>
      {[0, 1, 2, 3, 4].map((i) => (
        <Bar key={i} index={i} />
      ))}
    </View>
  );
}

function Bar({ index }: { index: number }) {
  const t = useSharedValue(0.35);
  useEffect(() => {
    t.value = withDelay(index * 90, withRepeat(withTiming(1, { duration: 420 + index * 40, easing: Easing.inOut(Easing.quad) }), -1, true));
  }, [index, t]);
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: t.value }] }));
  return <Animated.View style={[styles.bar, style]} />;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.base, backgroundImage: screenGlow },
  body: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.xl, gap: 14 },
  title: { color: colors.text, fontSize: type.display, lineHeight: 40, fontWeight: '800', marginTop: 4 },
  field: {
    minHeight: 62,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 2.5,
    borderColor: colors.primary,
    backgroundColor: colors.card,
  },
  input: { flex: 1, minWidth: 0, color: colors.text, fontSize: 21, fontWeight: '700', minHeight: 56, letterSpacing: 0 },
  clear: { width: 32, height: 32, borderRadius: 16, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' },
  methods: { flexDirection: 'row', gap: 8 },
  method: {
    flex: 1,
    minHeight: 52,
    borderRadius: 18,
    backgroundColor: colors.card,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 8,
  },
  methodOn: { backgroundColor: colors.primary, backgroundImage: primaryGradient },
  methodText: { flexShrink: 1, color: colors.text, fontSize: 16, fontWeight: '800' },
  ink: { color: colors.ink },
  listBlock: { gap: 10 },
  section: { color: colors.textSecondary, fontSize: type.body, fontWeight: '800', marginTop: 4 },
  row: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: colors.card,
  },
  tile: { width: 46, height: 46, borderRadius: 15, backgroundColor: colors.logoInner, alignItems: 'center', justifyContent: 'center' },
  rowCopy: { flex: 1, gap: 2 },
  rowTitle: { color: colors.text, fontSize: 19, lineHeight: 23, fontWeight: '800' },
  rowDetail: { color: colors.textSecondary, fontSize: 15, lineHeight: 19 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 4 },
  noteText: { flex: 1, color: colors.textSecondary, fontSize: 16, lineHeight: 21 },
  voice: { backgroundColor: colors.card, borderRadius: 24, padding: 14, gap: 12 },
  voiceRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  micRing: { width: 56, height: 56, borderRadius: 28, borderWidth: 2.5, borderColor: colors.ring, alignItems: 'center', justifyContent: 'center' },
  micRingOn: { borderColor: colors.primary, boxShadow: '0 0 18px rgba(108,242,210,0.45)' },
  voiceCopy: { flex: 1, gap: 2 },
  voiceTitle: { color: colors.text, fontSize: 21, fontWeight: '800' },
  transcript: { color: colors.primary, fontSize: 17, fontWeight: '700' },
  bars: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 32 },
  bar: { width: 5, height: 30, borderRadius: 3, backgroundColor: colors.primary },
  voiceButton: {
    minHeight: 54,
    borderRadius: 18,
    backgroundColor: colors.raised,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  voiceButtonPrimary: { backgroundColor: colors.primary, backgroundImage: primaryGradient },
  voiceButtonText: { color: colors.text, fontSize: 18, fontWeight: '800' },
  pressed: { opacity: 0.8, transform: [{ scale: 0.98 }] },
});
