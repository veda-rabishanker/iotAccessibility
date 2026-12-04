import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionButton, BackButton, Card, Heading, Mascot, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { useCameraStatus } from '@/hooks/use-strider-devices';
import { getLiveDetectorSource, setLiveDetectorSource } from '@/lib/live-detector-setting';

const CAMERA_STATUS = { searching: 'Looking…', connected: 'Connected', missing: 'Not found' } as const;

export default function CameraScreen() {
  const camera = useCameraStatus(8000);
  // Live warnings from the laptop (default) or worked out on this phone (needs a development
  // build with the models; without them the session quietly uses the laptop).
  const [onPhone, setOnPhone] = useState(false);
  useEffect(() => {
    void getLiveDetectorSource().then((source) => setOnPhone(source === 'phone'));
  }, []);

  const toggleOnPhone = () => {
    const next = !onPhone;
    setOnPhone(next);
    void setLiveDetectorSource(next ? 'phone' : 'laptop');
    AccessibilityInfo.announceForAccessibility(
      next ? 'Warnings from this phone.' : 'Warnings from the laptop.',
    );
  };

  const pairCamera = () => {
    Alert.alert(
      'Pair a different camera',
      'Turn on the new camera and wait 30 seconds. If it does not know your hotspot, it makes its own Wi-Fi, Strider-CAM: join it in Settings, then pick your hotspot on the page that opens. The camera then joins your hotspot by itself.',
      [{ text: 'OK' }],
    );
  };

  return (
    <Screen>
      <BackButton fallback="/home" />
      <Heading>Collar camera</Heading>

      <Card style={styles.statusCard}>
        <View style={styles.cameraHero}>
          <Mascot height={110} dimmed={camera !== 'connected'} />
        </View>
        <View accessible accessibilityLabel={`Status: ${CAMERA_STATUS[camera]}.`} style={styles.statusRow}>
          <Text allowFontScaling style={styles.rowLabel}>Status</Text>
          <Text allowFontScaling style={[styles.statusValue, camera === 'missing' && styles.statusBad]}>{CAMERA_STATUS[camera]}</Text>
        </View>
        <ActionButton
          label="Check aim in live view"
          accessibilityHint="Shows the collar camera video so a sighted helper can check where it points."
          onPress={() => router.push('/live-view' as never)}
          tone="outline"
          style={styles.testButton}
        />
      </Card>

      <Card style={styles.sharingCard}>
        <View style={styles.sharingCopy}>
          <Text allowFontScaling style={styles.sharingTitle}>
            Find obstacles on{'\n'}this phone
          </Text>
          <Text allowFontScaling style={styles.sharingCaption}>
            Needs a Mac-made build. Off uses the laptop.
          </Text>
        </View>
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Find obstacles on this phone"
          accessibilityHint="Live warnings come from this phone. Off uses the laptop instead."
          accessibilityState={{ checked: onPhone }}
          onPress={toggleOnPhone}
          style={({ pressed }) => [styles.switchTrack, onPhone && styles.switchTrackOn, pressed && styles.pressed]}>
          {onPhone ? (
            <Text allowFontScaling style={styles.switchWordOn}>On</Text>
          ) : null}
          <View style={[styles.switchKnob, !onPhone && styles.switchKnobOff]} />
          {onPhone ? null : (
            <Text allowFontScaling style={styles.switchWordOff}>Off</Text>
          )}
        </Pressable>
      </Card>

      <ActionButton
        label="Detection preview"
        accessibilityHint="Shows what this phone's obstacle detector sees, with boxes. For testing with a sighted helper."
        onPress={() => router.push('/detection-preview' as never)}
        tone="outline"
        style={styles.footerButton}
      />
      <ActionButton
        label="Your height"
        accessibilityHint="Sets how high the collar camera sits, for distances to obstacles."
        onPress={() => router.push('/height' as never)}
        tone="outline"
        style={styles.footerButton}
      />
      <ActionButton
        label="Wristband"
        accessibilityHint="Finds the wrist vibration unit and lets you feel each pattern."
        onPress={() => router.push('/wristband' as never)}
        tone="outline"
        style={styles.footerButton}
      />
      <ActionButton
        label="Veer test"
        accessibilityHint="Tests veer detection for street crossings, with the phone in your pocket."
        onPress={() => router.push('/veer-test' as never)}
        tone="outline"
        style={styles.footerButton}
      />
      <ActionButton
        label="Cue preferences"
        accessibilityHint="Opens cue preferences."
        onPress={() => router.push('/cue-preferences' as never)}
        tone="outline"
        style={styles.footerButton}
      />
      <ActionButton
        label="Pair a different camera"
        onPress={pairCamera}
        tone="outline"
        style={styles.footerButton}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  cameraHero: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: spacing.sm,
    backgroundImage: 'radial-gradient(circle closest-side, rgba(60,235,215,0.30), transparent 74%)',
  },
  statusCard: {
    gap: spacing.sm,
  },
  statusRow: {
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  rowLabel: {
    color: colors.text,
    fontSize: type.body,
    flexShrink: 1,
  },
  statusValue: {
    color: colors.primary,
    fontSize: type.body,
    fontWeight: '800',
  },
  statusBad: { color: colors.stop },
  testButton: {
    minHeight: 56,
    borderRadius: radii.md,
    paddingHorizontal: 18,
  },
  sharingCard: {
    minHeight: 120,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: 18,
    paddingVertical: spacing.md,
  },
  sharingCopy: {
    flex: 1,
  },
  sharingTitle: {
    color: colors.text,
    fontSize: type.cardTitle,
    lineHeight: 28,
    fontWeight: '800',
  },
  sharingCaption: {
    color: colors.textSecondary,
    fontSize: type.caption,
    lineHeight: 22,
    marginTop: 4,
  },
  switchTrack: {
    width: 96,
    height: 56,
    borderRadius: radii.pill,
    borderColor: colors.primary,
    borderWidth: 3,
    backgroundColor: colors.base,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
  },
  switchTrackOn: {
    backgroundColor: colors.primary,
  },
  switchWordOn: {
    color: colors.base,
    fontSize: 17,
    fontWeight: '800',
    marginLeft: 8,
  },
  switchWordOff: {
    color: colors.primary,
    fontSize: 17,
    fontWeight: '800',
    marginRight: 8,
  },
  switchKnob: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: colors.base,
  },
  switchKnobOff: {
    borderWidth: 2,
    borderColor: colors.primary,
  },
  pressed: {
    opacity: 0.75,
  },
  footerButton: {
    minHeight: 56,
  },
});
