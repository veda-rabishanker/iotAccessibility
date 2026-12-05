import * as Speech from 'expo-speech';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton, BackButton, Body, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { DEFAULT_HEIGHT_M, heightShort, heightSpoken, parseHeight, stepHeight } from '@/lib/height';
import { getBodyHeightM, setBodyHeightM } from '@/lib/profile';

const QUESTION =
  'How tall are you? Say or type your height, for example five foot nine, or one seventy five centimetres. ' +
  'It sets how high your collar camera sits, so distances to obstacles are right.';

/**
 * Onboarding step and setting: the walker's height, which sets the collar camera's height
 * (72% of it) for distance estimates. Asked once after sign-in, changeable from Camera.
 * Typing, keyboard dictation (the microphone key) and Taller/Shorter buttons all work with
 * VoiceOver; the question is spoken when the screen opens.
 */
export default function HeightScreen() {
  const params = useLocalSearchParams<{ next?: string }>();
  const next = typeof params.next === 'string' && params.next ? params.next : null;
  const [text, setText] = useState('');
  const [stepped, setStepped] = useState<number | null>(null);
  const [saved, setSaved] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    getBodyHeightM().then((h) => {
      if (!cancelled && h !== null) setSaved(h);
    });
    Speech.speak(QUESTION, { rate: 1.0 });
    return () => {
      cancelled = true;
      Speech.stop();
    };
  }, []);

  const typed = parseHeight(text);
  const height = text.trim() ? typed : (stepped ?? saved);
  const status = text.trim()
    ? typed
      ? `That is ${heightShort(typed)}.`
      : 'Not sure what height that is. Try "5 foot 9" or "175 cm".'
    : height
      ? `${heightShort(height)}${stepped === null && saved !== null ? ' (saved)' : ''}`
      : 'No height yet.';

  const step = (inches: number) => {
    const base = typed ?? stepped ?? saved ?? DEFAULT_HEIGHT_M;
    const h = stepHeight(base, inches);
    setText('');
    setStepped(h);
    AccessibilityInfo.announceForAccessibility(heightSpoken(h));
  };

  const leave = () => {
    Speech.stop();
    if (next) router.replace(next as never);
    else if (router.canGoBack()) router.back();
    else router.replace('/home' as never);
  };

  const save = async () => {
    if (!height) return;
    await setBodyHeightM(height);
    setSaved(height);
    Speech.stop();
    Speech.speak(`Saved. ${heightSpoken(height)}.`, { rate: 1.05 });
    leave();
  };

  return (
    <Screen>
      {next ? null : <BackButton fallback="/camera" />}
      <Heading>How tall are you?</Heading>
      <Body style={styles.note}>
        Your height sets how high the collar camera sits, so it can tell how far away obstacles are. It stays on
        this phone.
      </Body>

      <Text nativeID="height-label" allowFontScaling style={styles.label}>
        Your height
      </Text>
      <TextInput
        accessibilityLabelledBy="height-label"
        accessibilityLabel="Your height"
        accessibilityHint='For example "5 foot 9" or "175 centimetres". The microphone on the keyboard dictates.'
        value={text}
        onChangeText={(v) => {
          setText(v);
          setStepped(null);
        }}
        onSubmitEditing={save}
        placeholder="5 ft 9  or  175 cm"
        placeholderTextColor={colors.textSecondary}
        autoCorrect={false}
        returnKeyType="done"
        allowFontScaling
        style={styles.input}
      />
      <Text accessibilityRole="text" accessibilityLiveRegion="polite" allowFontScaling style={styles.status}>
        {status}
      </Text>

      <View style={styles.steps}>
        <ActionButton label="Shorter" accessibilityHint="One inch shorter" onPress={() => step(-1)} tone="outline" style={styles.stepButton} />
        <ActionButton label="Taller" accessibilityHint="One inch taller" onPress={() => step(1)} tone="outline" style={styles.stepButton} />
      </View>

      <ActionButton label="Save" disabled={!height} onPress={save} style={styles.button} />
      {next ? (
        <ActionButton
          label="Skip for now"
          accessibilityHint="Uses a typical height until you set yours in Camera settings"
          onPress={leave}
          tone="outline"
          style={styles.button}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: type.caption, lineHeight: 22 },
  label: { color: colors.text, fontSize: type.body, fontWeight: '700', marginTop: spacing.sm },
  input: {
    letterSpacing: 0,
    minHeight: 56,
    borderRadius: radii.md,
    borderWidth: 2,
    borderColor: colors.primary,
    color: colors.text,
    fontSize: type.body,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.card,
  },
  status: { color: colors.primary, fontSize: type.body, fontWeight: '700' },
  steps: { flexDirection: 'row', gap: spacing.sm },
  stepButton: { flex: 1, minHeight: 56 },
  button: { minHeight: 56 },
});
