import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeInDown, FadeInUp, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { Icon } from '@/components/icon';
import { ActionButton, LogoMark, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { getBodyHeightM } from '@/lib/profile';

/** After sign-in: ask the walker's height once (it sets the collar camera height), then Home. */
async function goOn() {
  const height = await getBodyHeightM();
  if (height === null) router.replace({ pathname: '/height', params: { next: '/home' } } as never);
  else router.replace('/home' as never);
}

type UnlockState = 'ready' | 'scanning' | 'passcode';

/** Design screen 01: logo, "Sign in", Face ID or the device passcode (prototype: any 4 digits). */
export default function LoginScreen() {
  const [state, setState] = useState<UnlockState>('ready');
  const [passcode, setPasscode] = useState('');
  const scanGeneration = useRef(0);

  // The logo breathes gently while waiting.
  const glow = useSharedValue(1);
  useEffect(() => {
    glow.value = withRepeat(withTiming(1.04, { duration: 1800, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [glow]);
  const logoStyle = useAnimatedStyle(() => ({ transform: [{ scale: glow.value }] }));

  function unlock() {
    const generation = ++scanGeneration.current;
    setState('scanning');
    AccessibilityInfo.announceForAccessibility('Face ID scanning');
    setTimeout(() => {
      if (generation !== scanGeneration.current) return;
      AccessibilityInfo.announceForAccessibility('Signed in. Ready to walk.');
      void goOn();
    }, 900);
  }

  function submitPasscode() {
    AccessibilityInfo.announceForAccessibility('Passcode accepted. Ready to walk.');
    void goOn();
  }

  return (
    <Screen scroll={false} bottomInset={24}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
      <View style={styles.hero}>
        <Animated.View entering={FadeIn.duration(600)} style={[styles.logoWrap, logoStyle]}>
          {state === 'passcode' ? null : <View style={styles.logoGlow} />}
          <LogoMark size={state === 'passcode' ? 110 : 190} />
        </Animated.View>
        <Animated.Text entering={FadeInUp.delay(150).duration(450)} allowFontScaling style={styles.brand}>
          Strider
        </Animated.Text>
        <Animated.Text entering={FadeInUp.delay(230).duration(450)} accessibilityRole="header" allowFontScaling style={styles.title}>
          Sign in
        </Animated.Text>
      </View>

      {state === 'passcode' ? (
        <Animated.View entering={FadeInDown.duration(300)} style={styles.dock}>
          <TextInput
            accessibilityLabel="Passcode"
            accessibilityHint="Enter four digits"
            allowFontScaling
            autoFocus
            keyboardType="number-pad"
            maxLength={4}
            onChangeText={(value) => {
              const digits = value.replace(/\D/g, '');
              setPasscode(digits);
              // The number pad has no return key: the fourth digit signs in.
              if (digits.length === 4) submitPasscode();
            }}
            placeholder="••••"
            placeholderTextColor={colors.textSecondary}
            secureTextEntry
            style={styles.input}
            value={passcode}
          />
          <ActionButton disabled={passcode.length !== 4} label="Continue" onPress={submitPasscode} />
          <ActionButton
            icon={<Icon name="faceid" size={22} color={colors.text} />}
            label="Use Face ID instead"
            onPress={() => {
              setPasscode('');
              setState('ready');
            }}
            tone="outline"
          />
        </Animated.View>
      ) : (
        <Animated.View entering={FadeInDown.delay(300).duration(400)} style={styles.dock}>
          {state === 'scanning' ? (
            <Text accessibilityLiveRegion="polite" allowFontScaling style={styles.scanning}>
              Scanning with Face ID…
            </Text>
          ) : null}
          <ActionButton
            accessibilityHint="Uses Face ID to open your Strider account."
            disabled={state === 'scanning'}
            icon={<Icon name="faceid" size={22} color={colors.ink} />}
            label="Sign in with Face ID"
            onPress={unlock}
          />
          <ActionButton
            icon={<Icon name="lock" size={22} color={colors.text} />}
            label="Use device passcode"
            onPress={() => {
              scanGeneration.current += 1;
              setState('passcode');
            }}
            tone="outline"
          />
        </Animated.View>
      )}
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hero: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  logoWrap: { alignItems: 'center', justifyContent: 'center', marginBottom: spacing.lg },
  logoGlow: {
    position: 'absolute',
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundImage: 'radial-gradient(circle closest-side, rgba(60,235,215,0.28), rgba(60,235,215,0.06) 60%, transparent 75%)',
  },
  brand: { color: colors.primary, fontSize: 30, fontWeight: '800', letterSpacing: 0.4 },
  title: { color: colors.text, fontSize: type.display, lineHeight: 42, fontWeight: '800' },
  dock: { gap: 12 },
  scanning: { color: colors.textSecondary, fontSize: type.body, textAlign: 'center' },
  input: {
    minHeight: 64,
    borderColor: colors.primary,
    borderWidth: 2.5,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    color: colors.text,
    fontSize: 28,
    // No letterSpacing: iOS reuses native text inputs and the spacing leaked into the next
    // screen's search field.
    letterSpacing: 0,
    textAlign: 'center',
  },
});
