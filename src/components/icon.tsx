import { View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { ICONS, type IconName } from '@/components/icon-paths';

export type { IconName };

/** One of the design's icons (decorative: hidden from screen readers; the label says it). */
export function Icon({ name, size = 24, color = 'currentColor' }: { name: IconName; size?: number; color?: string }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ width: size, height: size }}>
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.25}
      strokeLinecap="round"
      strokeLinejoin="round">
      {ICONS[name].map((el, i) => {
        const fill = 'fill' in el && el.fill ? color : 'none';
        const stroke = 'fill' in el && el.fill ? 'none' : color;
        if (el.t === 'path') return <Path key={i} d={el.d} fill={fill} stroke={stroke} strokeWidth={'sw' in el ? el.sw : 2.25} />;
        if (el.t === 'circle') return <Circle key={i} cx={el.cx} cy={el.cy} r={el.r} fill={fill} stroke={stroke} />;
        return <Rect key={i} x={el.x} y={el.y} width={el.w} height={el.h} rx={'rx' in el ? el.rx : 0} fill={fill} stroke={stroke} />;
      })}
    </Svg>
    </View>
  );
}
