import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, ZoomIn } from 'react-native-reanimated';

import { Icon, type IconName } from '@/components/icon';
import { colors, primaryGradient } from '@/constants/strider-theme';
import { addCell, cellLabel, type Dot } from '@/lib/braille';

/** Braille cell layout: dots 1-3 down the left column, 4-6 down the right. */
const ROWS: [Dot, Dot][] = [
  [1, 4],
  [2, 5],
  [3, 6],
];

/**
 * Six-dot braille entry (design screen 12): press the dots of one cell, then Add letter.
 * Letters go on the end of `text`. Each dot is a checkbox for VoiceOver; the status line
 * ("Dots 1 4 = c") is announced as dots change.
 */
export function BraillePad({ text, onChange }: { text: string; onChange: (text: string) => void }) {
  const [dots, setDots] = useState<Set<Dot>>(new Set());
  const [numberMode, setNumberMode] = useState(false);
  const label = cellLabel(dots, numberMode);

  const toggle = (d: Dot) => {
    const next = new Set(dots);
    if (next.has(d)) next.delete(d);
    else next.add(d);
    setDots(next);
    void Haptics.selectionAsync();
    AccessibilityInfo.announceForAccessibility(cellLabel(next, numberMode));
  };

  const add = () => {
    const result = addCell(text, dots, numberMode);
    if (!result) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      AccessibilityInfo.announceForAccessibility(dots.size ? 'Not a letter. Change the dots.' : 'No dots pressed.');
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onChange(result.text);
    setNumberMode(result.numberMode);
    setDots(new Set());
    AccessibilityInfo.announceForAccessibility(result.text.length > text.length ? `Added ${result.text.slice(-1)}` : 'Number sign');
  };

  const space = () => {
    if (text && !text.endsWith(' ')) onChange(`${text} `);
    setNumberMode(false);
    setDots(new Set());
  };

  const remove = () => {
    if (text) onChange(text.slice(0, -1));
    void Haptics.selectionAsync();
  };

  return (
    <Animated.View entering={FadeIn.duration(250)} style={styles.panel}>
      <View style={styles.header}>
        <Text allowFontScaling style={styles.headerText}>
          English · Grade 1
        </Text>
        <Text accessibilityLiveRegion="polite" allowFontScaling style={[styles.headerText, styles.status]}>
          {label === 'No dots' ? 'Press dots' : label}
        </Text>
      </View>
      <View style={styles.row}>
        <View accessibilityLabel="Braille dots" style={styles.grid}>
          {ROWS.map((pair) => (
            <View key={pair[0]} style={styles.gridRow}>
              {pair.map((d) => {
                const on = dots.has(d);
                return (
                  <Pressable
                    key={d}
                    accessibilityLabel={`Dot ${d}`}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on }}
                    onPress={() => toggle(d)}
                    style={({ pressed }) => [styles.dot, on && styles.dotOn, pressed && styles.pressed]}>
                    <View style={[styles.pip, on && styles.pipOn]}>
                      {on ? <Animated.View entering={ZoomIn.duration(160)} style={styles.pipFill} /> : null}
                    </View>
                    <Text allowFontScaling style={[styles.dotNum, on && styles.ink]}>
                      {d}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
        <View style={styles.actions}>
          <PadButton icon="plus" label="Add letter" onPress={add} primary />
          <PadButton icon="space" label="Space" onPress={space} />
          <PadButton icon="delete" label="Delete" onPress={remove} />
          <PadButton icon="undo" label="Clear dots" onPress={() => setDots(new Set())} />
        </View>
      </View>
    </Animated.View>
  );
}

function PadButton({ icon, label, onPress, primary }: { icon: IconName; label: string; onPress: () => void; primary?: boolean }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.padButton, primary && styles.padPrimary, pressed && styles.pressed]}>
      <Icon name={icon} size={18} color={primary ? colors.ink : colors.text} />
      <Text allowFontScaling numberOfLines={1} style={[styles.padText, primary && styles.ink]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: { backgroundColor: colors.card, borderRadius: 24, padding: 12, gap: 10 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 4, gap: 8 },
  headerText: { color: colors.text, fontSize: 16, fontWeight: '800' },
  status: { color: colors.primary },
  row: { flexDirection: 'row', gap: 10 },
  grid: { gap: 8 },
  gridRow: { flexDirection: 'row', gap: 8 },
  dot: {
    width: 76,
    height: 50,
    borderRadius: 16,
    borderWidth: 2,
    borderColor: colors.ring,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  dotOn: { backgroundColor: colors.primary, backgroundImage: primaryGradient, borderColor: 'transparent' },
  pip: { width: 22, height: 22, borderRadius: 11, borderWidth: 2.5, borderColor: colors.text, alignItems: 'center', justifyContent: 'center' },
  pipOn: { borderColor: colors.ink },
  pipFill: { width: 14, height: 14, borderRadius: 7, backgroundColor: colors.ink },
  dotNum: { color: colors.text, fontSize: 18, fontWeight: '800' },
  ink: { color: colors.ink },
  actions: { flex: 1, gap: 8 },
  padButton: {
    flex: 1,
    minHeight: 40,
    borderRadius: 14,
    backgroundColor: colors.raised,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 8,
  },
  padPrimary: { backgroundColor: colors.primary, backgroundImage: primaryGradient },
  padText: { color: colors.text, fontSize: 15, fontWeight: '800', flexShrink: 1 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.97 }] },
});
