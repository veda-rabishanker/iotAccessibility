import { Image } from 'expo-image';
import { router } from 'expo-router';
import type { PropsWithChildren, ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, type TextStyle, View, type ViewStyle } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors, primaryGradient, radii, screenGlow, spacing, type } from '@/constants/strider-theme';

export function Screen({ children, scroll = true, bottomInset = 20 }: PropsWithChildren<{ scroll?: boolean; bottomInset?: number }>) {
  const content = scroll ? (
    <ScrollView contentContainerStyle={[styles.screenContent, { paddingBottom: bottomInset }]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>{children}</ScrollView>
  ) : <View style={[styles.screenContent, styles.flex, { paddingBottom: bottomInset }]}>{children}</View>;
  return <SafeAreaView style={styles.safe}>{content}</SafeAreaView>;
}

export function Heading({ children, style, accessibilityLabel }: PropsWithChildren<{ style?: TextStyle; accessibilityLabel?: string }>) {
  return <Text accessibilityRole="header" accessibilityLabel={accessibilityLabel} allowFontScaling style={[styles.heading, style]}>{children}</Text>;
}
export function Body({ children, style }: PropsWithChildren<{ style?: TextStyle }>) {
  return <Text allowFontScaling style={[styles.body, style]}>{children}</Text>;
}
export function Card({ children, style, accessible, accessibilityLabel }: PropsWithChildren<{ style?: ViewStyle; accessible?: boolean; accessibilityLabel?: string }>) {
  return <View accessible={accessible} accessibilityLabel={accessibilityLabel} style={[styles.card, style]}>{children}</View>;
}

type ButtonProps = { label: string; onPress: () => void; icon?: ReactNode; accessibilityHint?: string; disabled?: boolean; style?: ViewStyle; tone?: 'primary' | 'outline' | 'pause' | 'stop' };
export function ActionButton({ label, onPress, icon, accessibilityHint, disabled, style, tone = 'primary' }: ButtonProps) {
  const palette = { primary: styles.primaryButton, outline: styles.outlineButton, pause: styles.pauseButton, stop: styles.stopButton }[tone];
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityHint={accessibilityHint} accessibilityState={{ disabled: !!disabled }} disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.action, palette, pressed && styles.pressed, disabled && styles.disabled, style]}>
      {icon}<Text allowFontScaling style={[styles.actionText, tone === 'outline' && styles.outlineText, tone === 'pause' && styles.pauseText, tone === 'stop' && styles.stopText]}>{label}</Text>
    </Pressable>
  );
}

export function BackButton({ fallback = '/home' }: { fallback?: string }) {
  return <ActionButton label="Back" accessibilityHint="Returns to the previous screen" onPress={() => (router.canGoBack() ? router.back() : router.replace(fallback as never))} icon={<Text style={styles.backIcon}>‹</Text>} tone="outline" style={styles.backButton} />;
}

const striderLogo = require('@/assets/images/strider-logo.png');
const mascot = require('@/assets/images/mascot.png');

/** Shaurya's mascot (owl-robot with glasses and signal waves). 401 x 520. */
export function Mascot({ height = 200, dimmed = false }: { height?: number; dimmed?: boolean }) {
  return (
    <Image
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      contentFit="contain"
      source={mascot}
      style={{ height, width: (height * 401) / 520, opacity: dimmed ? 0.55 : 1 }}
    />
  );
}

export function LogoMark({ size = 92 }: { size?: number; showSignal?: boolean; color?: string }) {
  return (
    <Image
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      contentFit="contain"
      source={striderLogo}
      style={{ width: size, height: size }}
    />
  );
}

const navHome = require('@/assets/images/tabIcons/nav-home.png');
const navAlerts = require('@/assets/images/tabIcons/nav-alerts.png');

/** Design tab bar: Home and Route Alerts (the community obstacle list). */
export function BottomTabs({ selected }: { selected: 'home' | 'community' }) {
  return (
    <View accessibilityRole="tablist" style={styles.tabs}>
      <Tab label="Home" selected={selected === 'home'} onPress={() => router.replace('/home' as never)} icon={navHome} />
      <Tab label="Route Alerts" selected={selected === 'community'} onPress={() => router.replace('/community' as never)} icon={navAlerts} />
    </View>
  );
}
function Tab({ label, selected, onPress, icon }: { label: string; selected: boolean; onPress: () => void; icon: number }) {
  return (
    <Pressable accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected }} onPress={onPress} style={[styles.tab, selected && styles.tabSelected]}>
      <Image accessibilityElementsHidden contentFit="contain" source={icon} style={styles.tabIcon} />
      <Text allowFontScaling style={[styles.tabText, selected && styles.tabTextSelected]}>{label}</Text>
    </Pressable>
  );
}

export function Check({ selected }: { selected: boolean }) {
  return <View style={[styles.check, selected && styles.checkSelected]}>{selected && <Text style={styles.checkGlyph}>✓</Text>}</View>;
}
export function MapBackdrop({ children }: PropsWithChildren) {
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.map}>{[58, 180, 302].map((left) => <View key={`v-${left}`} style={[styles.mapVertical, { left }]} />)}{[58, 190, 310].map((top) => <View key={`h-${top}`} style={[styles.mapHorizontal, { top }]} />)}{children}</View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 }, safe: { flex: 1, backgroundColor: colors.base, backgroundImage: screenGlow }, screenContent: { flexGrow: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.md },
  heading: { color: colors.text, fontSize: type.title, fontWeight: '800', lineHeight: 34 }, body: { color: colors.textSecondary, fontSize: type.body, lineHeight: 25 },
  card: { backgroundColor: colors.card, borderRadius: 24, padding: spacing.md },
  action: { minHeight: 64, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  primaryButton: { backgroundColor: colors.primary, backgroundImage: primaryGradient, boxShadow: '0 10px 26px rgba(60,230,210,0.22)' }, outlineButton: { backgroundColor: colors.raised }, pauseButton: { backgroundColor: colors.pause }, stopButton: { backgroundColor: colors.stop },
  actionText: { color: colors.ink, fontSize: 20, fontWeight: '800', textAlign: 'center' }, outlineText: { color: colors.text }, pauseText: { color: colors.pauseInk }, stopText: { color: colors.stopInk }, pressed: { opacity: 0.78, transform: [{ scale: 0.99 }] }, disabled: { opacity: 0.5 },
  backButton: { minHeight: 52, alignSelf: 'flex-start', paddingHorizontal: 18, borderRadius: 18 }, backIcon: { color: colors.text, fontSize: 36, lineHeight: 32 },
  tabs: { minHeight: 80, flexDirection: 'row', gap: 8, paddingHorizontal: 14, paddingTop: 8, paddingBottom: 6, backgroundColor: '#07171A', marginHorizontal: -spacing.lg, marginBottom: -20 }, tab: { flex: 1, minHeight: 64, borderRadius: 20, alignItems: 'center', justifyContent: 'center', gap: 3 }, tabSelected: { backgroundColor: '#12373A' }, tabIcon: { width: 30, height: 28 }, tabText: { color: colors.textSecondary, fontSize: 17, fontWeight: '700' }, tabTextSelected: { color: colors.primary, fontWeight: '800' },
  check: { width: 30, height: 30, borderRadius: 15, borderWidth: 3, borderColor: colors.primary, alignItems: 'center', justifyContent: 'center' }, checkSelected: { backgroundColor: colors.logoInner, borderColor: colors.base }, checkGlyph: { color: colors.primary, fontSize: 22, fontWeight: '900', lineHeight: 24 },
  map: { height: 370, marginHorizontal: -spacing.lg, marginTop: -spacing.sm, backgroundColor: colors.logoInner, overflow: 'hidden' }, mapVertical: { position: 'absolute', top: 0, bottom: 0, width: 16, backgroundColor: '#17675F' }, mapHorizontal: { position: 'absolute', left: 0, right: 0, height: 16, backgroundColor: '#17675F' },
});
