import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { ActionButton, BottomTabs, Heading, LogoMark, Mascot, Screen } from '@/components/strider-ui';
import { colors, primaryGradient, spacing, type } from '@/constants/strider-theme';
import { useCameraStatus } from '@/hooks/use-strider-devices';

type GuidanceMode = 'general' | 'crosswalk' | 'depth';

const guidanceOptions: { id: GuidanceMode; title: string; detail: string }[] = [
  { id: 'general', title: 'General guidance', detail: 'Everything, all at once' },
  { id: 'crosswalk', title: 'Crosswalk assistance', detail: 'Find it, line up, cross straight' },
  { id: 'depth', title: 'Depth perception', detail: 'Steps, curbs and drop-offs' },
];

const CAMERA_TEXT = {
  searching: { label: 'Looking for the camera…', spoken: 'Looking for the collar camera.' },
  connected: { label: 'Camera connected', spoken: 'Collar camera connected.' },
  missing: { label: 'Camera disconnected', spoken: 'Collar camera disconnected. Connect the camera to start.' },
} as const;

/** "Start session" without a route: live warnings and crossing help, no directions. */
const FREE_WALK = 'Free walk';

export default function HomeScreen() {
  const [selected, setSelected] = useState<GuidanceMode>('general');
  const selectedOption = guidanceOptions.find((option) => option.id === selected) ?? guidanceOptions[0];
  const camera = useCameraStatus();
  const { fontScale } = useWindowDimensions();

  return (
    <Screen scroll bottomInset={20}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.brandRow}>
        <LogoMark size={36} />
        <Text allowFontScaling style={styles.brand}>
          Strider
        </Text>
      </View>

      <View style={styles.hero}>
        <Heading style={styles.heading}>Ready to walk?</Heading>
        {fontScale < 1.5 ? (
          <View style={styles.heroArt}>
            <View style={styles.heroGlow} />
            <Mascot height={140} />
          </View>
        ) : null}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={CAMERA_TEXT[camera].spoken}
        accessibilityHint="Opens camera settings."
        onPress={() => router.push('/camera' as never)}
        style={({ pressed }) => [styles.chip, camera === 'missing' && styles.chipBad, pressed && styles.pressed]}>
        <View style={[styles.chipDot, camera === 'missing' && styles.chipDotBad, camera === 'searching' && styles.chipDotWait]} />
        <Text allowFontScaling style={styles.chipText}>
          {CAMERA_TEXT[camera].label}
        </Text>
        <Text accessibilityElementsHidden style={styles.chev}>
          ›
        </Text>
      </Pressable>
      {camera === 'missing' ? (
        <Text allowFontScaling style={styles.hint}>
          Connect the camera to start.
        </Text>
      ) : null}

      <Text accessibilityRole="header" allowFontScaling style={styles.sectionLabel}>
        Guidance mode
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Guidance mode" style={styles.modes}>
        {guidanceOptions.map((option) => {
          const isSelected = option.id === selected;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="radio"
              accessibilityLabel={`${option.title}. ${option.detail}.`}
              accessibilityState={{ checked: isSelected }}
              onPress={() => setSelected(option.id)}
              style={({ pressed }) => [styles.modeCard, isSelected && styles.modeSelected, pressed && styles.pressed]}>
              <View style={[styles.tile, isSelected && styles.tileSelected]}>
                <GuidanceIcon id={option.id} />
              </View>
              <View style={styles.modeCopy}>
                <Text allowFontScaling style={[styles.modeTitle, isSelected && styles.inkText]}>
                  {option.title}
                </Text>
                <Text allowFontScaling style={[styles.modeDetail, isSelected && styles.inkText]}>
                  {option.detail}
                </Text>
              </View>
              <View accessibilityElementsHidden style={[styles.radio, isSelected && styles.radioSelected]}>
                {isSelected ? <Text style={styles.radioCheck}>✓</Text> : null}
              </View>
            </Pressable>
          );
        })}
      </View>

      <ActionButton
        label="Choose destination"
        accessibilityHint={`Plans a route for ${selectedOption.title}.`}
        onPress={() => router.push({ pathname: '/navigate', params: { mode: selected } } as never)}
        tone="outline"
      />
      <ActionButton
        label="Start session"
        accessibilityHint={`Starts ${selectedOption.title} now, without a route.`}
        icon={
          <Text accessibilityElementsHidden allowFontScaling style={styles.play}>
            ▶
          </Text>
        }
        onPress={() => router.push({ pathname: '/session', params: { mode: selected, destination: FREE_WALK } } as never)}
      />

      <View style={styles.flexSpacer} />
      <BottomTabs selected="home" />
    </Screen>
  );
}

function GuidanceIcon({ id }: { id: GuidanceMode }) {
  if (id === 'general') {
    return (
      <View style={styles.cane}>
        <View style={styles.caneHook} />
        <View style={styles.caneShaft} />
      </View>
    );
  }
  if (id === 'crosswalk') {
    return (
      <View style={styles.bars}>
        <View style={styles.bar} />
        <View style={styles.bar} />
        <View style={styles.bar} />
      </View>
    );
  }
  return (
    <View style={styles.stairs}>
      <View style={[styles.stairTread, styles.stairTreadLow]} />
      <View style={[styles.stairRiser, styles.stairRiserLow]} />
      <View style={[styles.stairTread, styles.stairTreadMid]} />
      <View style={[styles.stairRiser, styles.stairRiserHigh]} />
      <View style={[styles.stairTread, styles.stairTreadHigh]} />
    </View>
  );
}

const styles = StyleSheet.create({
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 40 },
  brand: { color: colors.text, fontSize: 24, fontWeight: '800', letterSpacing: 0.3 },
  hero: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 132 },
  heading: { flex: 1, fontSize: type.display, lineHeight: 38 },
  heroArt: { width: 130, height: 140, alignItems: 'center', justifyContent: 'flex-end' },
  heroGlow: {
    position: 'absolute',
    top: -14,
    bottom: -6,
    left: -30,
    right: -22,
    backgroundImage: 'radial-gradient(circle closest-side, rgba(60,235,215,0.34), rgba(60,235,215,0.10) 58%, transparent 76%)',
  },
  chip: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: colors.card,
  },
  chipBad: { backgroundColor: colors.badSurface },
  chipDot: { width: 14, height: 14, borderRadius: 7, backgroundColor: colors.primary },
  chipDotBad: { backgroundColor: colors.stop },
  chipDotWait: { backgroundColor: colors.pause },
  chipText: { flex: 1, color: colors.text, fontSize: type.body, fontWeight: '800' },
  chev: { color: colors.textSecondary, fontSize: 28, lineHeight: 30 },
  hint: { color: colors.textSecondary, fontSize: type.caption },
  sectionLabel: { color: colors.textSecondary, fontSize: type.body, fontWeight: '800', marginTop: spacing.xs },
  modes: { gap: 10 },
  modeCard: {
    minHeight: 74,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 9,
    paddingLeft: 12,
    paddingRight: 16,
    borderRadius: 24,
    backgroundColor: colors.card,
    backgroundImage: 'linear-gradient(160deg, #143035, #0E2226)',
  },
  modeSelected: { backgroundColor: colors.primary, backgroundImage: primaryGradient, boxShadow: '0 12px 30px rgba(60,230,210,0.26)' },
  tile: { width: 52, height: 52, borderRadius: 17, backgroundColor: colors.logoInner, alignItems: 'center', justifyContent: 'center' },
  tileSelected: { backgroundColor: colors.ink },
  modeCopy: { flex: 1, gap: 2, minWidth: 0 },
  modeTitle: { color: colors.text, fontSize: 20, lineHeight: 24, fontWeight: '800' },
  modeDetail: { color: colors.textSecondary, fontSize: 16, lineHeight: 20 },
  inkText: { color: colors.ink },
  radio: { width: 36, height: 36, borderRadius: 18, borderWidth: 3, borderColor: colors.ring, alignItems: 'center', justifyContent: 'center' },
  radioSelected: { borderWidth: 0, backgroundColor: colors.ink },
  radioCheck: { color: colors.primary, fontSize: 20, fontWeight: '900', lineHeight: 22 },
  pressed: { opacity: 0.78 },
  play: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  flexSpacer: { flexGrow: 1, minHeight: spacing.sm },
  cane: { width: 18, height: 24, alignItems: 'flex-end' },
  caneHook: {
    width: 15,
    height: 11,
    borderWidth: 3,
    borderColor: colors.primary,
    borderBottomWidth: 0,
    borderTopLeftRadius: 9,
    borderTopRightRadius: 9,
  },
  caneShaft: { width: 3, height: 15, marginTop: -2, backgroundColor: colors.primary, borderRadius: 2 },
  bars: { width: 18, height: 15, justifyContent: 'space-between' },
  bar: { height: 3, borderRadius: 1.5, backgroundColor: colors.primary },
  stairs: { width: 22, height: 18 },
  stairTread: { position: 'absolute', height: 3, backgroundColor: colors.primary, borderRadius: 1.5 },
  stairRiser: { position: 'absolute', width: 3, backgroundColor: colors.primary, borderRadius: 1.5 },
  stairTreadLow: { left: 0, bottom: 0, width: 10 },
  stairRiserLow: { left: 8, bottom: 0, height: 10 },
  stairTreadMid: { left: 8, bottom: 7, width: 10 },
  stairRiserHigh: { left: 16, bottom: 7, height: 10 },
  stairTreadHigh: { left: 16, bottom: 14, width: 6 },
});
