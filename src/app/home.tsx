import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, LinearTransition } from 'react-native-reanimated';

import { Icon, type IconName } from '@/components/icon';
import { ActionButton, BottomTabs, Heading, Screen } from '@/components/strider-ui';
import { colors, primaryGradient, spacing, type } from '@/constants/strider-theme';
import { useCameraStatus } from '@/hooks/use-strider-devices';

type GuidanceMode = 'general' | 'crosswalk';

/**
 * General guidance: camera warnings about obstacles everywhere, plus crossing help at curbs.
 * Crosswalk assistance: the same warnings and crossing help, with the reminder that Strider
 * lines you up with a crosswalk but never says when it is safe to cross.
 */
const MODES: { id: GuidanceMode; title: string; icon: IconName }[] = [
  { id: 'general', title: 'General guidance', icon: 'nav' },
  { id: 'crosswalk', title: 'Crosswalk assistance', icon: 'bars' },
];

/** "Start session" without a route: live warnings and crossing help, no directions. */
const FREE_WALK = 'Free walk';

export default function HomeScreen() {
  const [selected, setSelected] = useState<GuidanceMode>('general');
  const camera = useCameraStatus();
  const missing = camera === 'missing';

  const cameraLabel = camera === 'connected' ? 'Camera connected' : camera === 'searching' ? 'Looking for the camera…' : 'Camera disconnected';

  return (
    <Screen bottomInset={20}>
      <Animated.View entering={FadeInDown.duration(380)}>
        <Heading style={styles.heading}>Ready to walk?</Heading>
      </Animated.View>

      <Animated.View entering={FadeInDown.delay(70).duration(380)} layout={LinearTransition}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={cameraLabel}
          accessibilityHint="Opens the collar camera screen."
          onPress={() => router.push('/camera' as never)}
          style={({ pressed }) => [styles.status, missing && styles.statusBad, pressed && styles.pressed]}>
          <Icon name={missing ? 'alert' : 'camera'} size={22} color={missing ? colors.stop : colors.primary} />
          <Text allowFontScaling numberOfLines={1} style={styles.statusText}>
            {cameraLabel}
          </Text>
          <Icon name="chev" size={22} color={colors.textSecondary} />
        </Pressable>
        {missing ? (
          <View style={styles.hint}>
            <Icon name="info" size={20} color={colors.textSecondary} />
            <Text allowFontScaling style={styles.hintText}>
              Connect the camera to start.
            </Text>
          </View>
        ) : null}
      </Animated.View>

      <Animated.Text entering={FadeInDown.delay(140).duration(380)} accessibilityRole="header" allowFontScaling style={styles.section}>
        Guidance mode
      </Animated.Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Guidance mode" style={styles.modes}>
        {MODES.map((m, i) => {
          const on = m.id === selected;
          return (
            <Animated.View key={m.id} entering={FadeInDown.delay(190 + i * 60).duration(380)}>
              <Pressable
                accessibilityRole="radio"
                accessibilityLabel={m.title}
                accessibilityState={{ checked: on }}
                onPress={() => setSelected(m.id)}
                style={({ pressed }) => [styles.mode, on && styles.modeOn, pressed && styles.pressed]}>
                <View style={[styles.tile, on && styles.tileOn]}>
                  <Icon name={m.icon} size={26} color={colors.primary} />
                </View>
                <Text allowFontScaling style={[styles.modeTitle, on && styles.ink]}>
                  {m.title}
                </Text>
                <View style={[styles.radio, on && styles.radioOn]}>{on ? <Icon name="check" size={20} color={colors.primary} /> : null}</View>
              </Pressable>
            </Animated.View>
          );
        })}
      </View>

      <View style={styles.spacer} />

      <Animated.View entering={FadeInDown.delay(320).duration(380)} style={styles.dock}>
        <ActionButton
          accessibilityHint="Search for a place and compare walking routes."
          icon={<Icon name="pin" size={22} color={colors.ink} />}
          label="Choose destination"
          onPress={() => router.push({ pathname: '/navigate', params: { mode: selected } } as never)}
        />
        <ActionButton
          accessibilityHint={missing ? 'Connect the camera first.' : 'Starts guidance now, without a route.'}
          disabled={missing}
          icon={<Icon name="play" size={20} color={colors.text} />}
          label="Start session"
          onPress={() => router.push({ pathname: '/session', params: { mode: selected, destination: FREE_WALK } } as never)}
          tone="outline"
        />
      </Animated.View>
      <BottomTabs selected="home" />
    </Screen>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: type.display, lineHeight: 40, marginTop: spacing.md },
  status: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    borderRadius: 20,
    backgroundColor: colors.card,
  },
  statusBad: { backgroundColor: colors.badSurface },
  statusText: { flex: 1, color: colors.text, fontSize: 18, fontWeight: '800' },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 18, backgroundColor: colors.card },
  hintText: { flex: 1, color: colors.text, fontSize: 17 },
  section: { color: colors.textSecondary, fontSize: type.body, fontWeight: '800', marginTop: spacing.sm },
  modes: { gap: 12 },
  mode: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingLeft: 12,
    paddingRight: 14,
    borderRadius: 24,
    backgroundColor: colors.card,
    backgroundImage: 'linear-gradient(160deg, #143035, #0E2226)',
  },
  modeOn: { backgroundColor: colors.primary, backgroundImage: primaryGradient, boxShadow: '0 12px 30px rgba(60,230,210,0.26)' },
  tile: { width: 52, height: 52, borderRadius: 17, backgroundColor: colors.logoInner, alignItems: 'center', justifyContent: 'center' },
  tileOn: { backgroundColor: colors.ink },
  modeTitle: { flex: 1, color: colors.text, fontSize: 21, lineHeight: 26, fontWeight: '800' },
  ink: { color: colors.ink },
  radio: { width: 36, height: 36, borderRadius: 18, borderWidth: 3, borderColor: colors.ring, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderWidth: 0, backgroundColor: colors.ink },
  spacer: { flexGrow: 1, minHeight: spacing.lg },
  dock: { gap: 12 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },
});
