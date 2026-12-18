import { Fragment, useRef, useState } from 'react';
import {
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatAmps, formatDateTime, formatShortDate, formatShortTime } from '@/lib/format';

export type LineChartPoint = {
  label: string;
  /** CT1 (GPIO 34). Null/missing means the channel is unavailable for this point. */
  value: number | null;
  /** CT2 (GPIO 35). Null/missing means the channel is unavailable for this point. */
  secondaryValue?: number | null;
  timestamp?: string;
};

type LineChartProps = {
  points: LineChartPoint[];
  height?: number;
  showLabels?: boolean;
  emptyLabel?: string;
  primaryColor?: string;
  secondaryColor?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  /** How point timestamps are shown on the x axis. */
  xLabelMode?: 'time' | 'date';
  /** Defaults to showing dots when there are 48 points or fewer. */
  showDots?: boolean;
};

const Y_AXIS_WIDTH = 48;
const PADDING_Y = 10;
const STROKE_WIDTH = 2.5;
const DOT_RADIUS = 3;

function isNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function niceCeiling(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const residual = value / magnitude;
  const nice =
    residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10;
  return nice * magnitude;
}

function formatTick(value: number) {
  if (value === 0) return '0';
  if (value >= 100) return value.toFixed(0);
  if (value >= 10) return value.toFixed(1);
  if (value >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

type Segment = {
  key: string;
  left: number;
  top: number;
  width: number;
  angle: number;
};

function buildSegments(
  values: (number | null | undefined)[],
  xFor: (index: number) => number,
  yFor: (value: number) => number,
): Segment[] {
  const segments: Segment[] = [];
  for (let index = 1; index < values.length; index += 1) {
    const start = values[index - 1];
    const end = values[index];
    if (!isNumber(start) || !isNumber(end)) continue;
    const x1 = xFor(index - 1);
    const y1 = yFor(start);
    const x2 = xFor(index);
    const y2 = yFor(end);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if (length < 0.01) continue;
    segments.push({
      key: String(index),
      left: (x1 + x2) / 2 - length / 2,
      top: (y1 + y2) / 2 - STROKE_WIDTH / 2,
      width: length,
      angle: Math.atan2(dy, dx),
    });
  }
  return segments;
}

function SegmentLine({ segment, color }: { segment: Segment; color: string }) {
  return (
    <View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: segment.left,
        top: segment.top,
        width: segment.width,
        height: STROKE_WIDTH,
        borderRadius: STROKE_WIDTH,
        backgroundColor: color,
        transform: [{ rotate: `${segment.angle}rad` }],
      }}
    />
  );
}

/**
 * Time-series current chart. Tap or drag across the plot to inspect the
 * nearest reading; missing values break the line instead of becoming zero.
 */
export function LineChart({
  points,
  height = 160,
  showLabels = true,
  emptyLabel = 'No data in this range.',
  primaryColor,
  secondaryColor,
  primaryLabel = 'Channel 1',
  secondaryLabel = 'Channel 2',
  xLabelMode = 'time',
  showDots,
}: LineChartProps) {
  const theme = useTheme();
  const [plotWidth, setPlotWidth] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const color = primaryColor ?? theme.accent;
  const color2 = secondaryColor ?? theme.warning;

  const numericValues = points
    .flatMap((point) => [point.value, point.secondaryValue])
    .filter(isNumber);
  const hasSecondary = points.some((point) => isNumber(point.secondaryValue));

  if (points.length === 0 || numericValues.length === 0) {
    return (
      <View style={[styles.empty, { height, borderColor: theme.border }]}>
        <ThemedText type="small" themeColor="textSecondary">
          {emptyLabel}
        </ThemedText>
      </View>
    );
  }

  const maxValue = niceCeiling(Math.max(...numericValues));
  const innerHeight = height - PADDING_Y * 2;
  const inset = DOT_RADIUS + 1;
  const usableWidth = Math.max(0, plotWidth - inset * 2);
  const count = points.length;
  const xFor = (index: number) =>
    inset + (count === 1 ? usableWidth / 2 : (index / (count - 1)) * usableWidth);
  const yFor = (value: number) =>
    PADDING_Y + (1 - Math.min(1, Math.max(0, value / maxValue))) * innerHeight;

  const dotsVisible = showDots ?? count <= 48;
  const primarySegments = buildSegments(
    points.map((point) => point.value),
    xFor,
    yFor,
  );
  const secondarySegments = hasSecondary
    ? buildSegments(
        points.map((point) => point.secondaryValue),
        xFor,
        yFor,
      )
    : [];

  const first = points[0];
  const middle = points[Math.floor(count / 2)];
  const last = points[count - 1];
  const selectedPoint =
    selectedIndex !== null && selectedIndex < points.length ? points[selectedIndex] : null;
  const labelFor = (point?: LineChartPoint) => {
    if (!point) return '';
    if (point.timestamp) {
      return xLabelMode === 'date'
        ? formatShortDate(point.timestamp)
        : formatShortTime(point.timestamp);
    }
    return point.label;
  };

  function handlePlotLayout(event: LayoutChangeEvent) {
    const nextWidth = Math.round(event.nativeEvent.layout.width);
    if (nextWidth !== plotWidth) setPlotWidth(nextWidth);
  }

  function selectNearestPoint(event: GestureResponderEvent) {
    if (plotWidth <= 0 || count === 0) return;
    const relativeX = event.nativeEvent.locationX;
    const nextIndex =
      count === 1 || usableWidth === 0
        ? 0
        : Math.round(((relativeX - inset) / usableWidth) * (count - 1));
    setSelectedIndex(Math.max(0, Math.min(count - 1, nextIndex)));
  }

  function handleTouchStart(event: GestureResponderEvent) {
    touchStart.current = {
      x: event.nativeEvent.locationX,
      y: event.nativeEvent.locationY,
    };
    selectNearestPoint(event);
  }

  function shouldHandleHorizontalMove(event: GestureResponderEvent) {
    const start = touchStart.current;
    if (!start) return false;
    const horizontalDistance = Math.abs(event.nativeEvent.locationX - start.x);
    const verticalDistance = Math.abs(event.nativeEvent.locationY - start.y);
    return horizontalDistance > verticalDistance;
  }

  return (
    <View style={styles.wrapper}>
      <View style={styles.legendRow}>
        <View style={styles.legendItem}>
          <View style={[styles.legendLine, { backgroundColor: color }]} />
          <ThemedText type="small" themeColor="textSecondary">
            {primaryLabel}
          </ThemedText>
        </View>
        {hasSecondary ? (
          <View style={styles.legendItem}>
            <View style={[styles.legendLine, { backgroundColor: color2 }]} />
            <ThemedText type="small" themeColor="textSecondary">
              {secondaryLabel}
            </ThemedText>
          </View>
        ) : null}
        <View style={styles.legendSpacer} />
        <ThemedText type="small" themeColor="textSecondary">
          Max {formatAmps(maxValue)}
        </ThemedText>
      </View>

      {selectedPoint ? (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.selection, { backgroundColor: theme.backgroundSelected }]}>
          <View style={styles.selectionValues}>
            {isNumber(selectedPoint.value) ? (
              <ThemedText type="smallBold" style={{ color }}>
                {primaryLabel} {formatAmps(selectedPoint.value)}
              </ThemedText>
            ) : null}
            {hasSecondary && isNumber(selectedPoint.secondaryValue) ? (
              <ThemedText type="smallBold" style={{ color: color2 }}>
                {secondaryLabel} {formatAmps(selectedPoint.secondaryValue)}
              </ThemedText>
            ) : null}
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {selectedPoint.timestamp
              ? formatDateTime(selectedPoint.timestamp)
              : selectedPoint.label}
          </ThemedText>
        </View>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          Tap or drag across the chart to inspect a reading.
        </ThemedText>
      )}

      <View style={styles.chartRow}>
        <View style={[styles.yAxis, { height }]}>
          {[1, 0.5, 0].map((fraction) => (
            <ThemedText
              key={fraction}
              themeColor="textSecondary"
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[
                styles.yLabel,
                styles.tickText,
                { top: PADDING_Y + fraction * innerHeight - 7 },
              ]}>
              {fraction === 1
                ? `${formatTick(maxValue)} A`
                : formatTick(maxValue * fraction)}
            </ThemedText>
          ))}
        </View>

        <View
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel={`${primaryLabel} current trend`}
          accessibilityHint="Tap or drag across the chart to inspect a reading."
          style={styles.plotArea}
          onLayout={handlePlotLayout}
          onTouchStart={handleTouchStart}
          onTouchEnd={() => {
            touchStart.current = null;
          }}
          onStartShouldSetResponder={() => false}
          onMoveShouldSetResponder={shouldHandleHorizontalMove}
          onResponderGrant={selectNearestPoint}
          onResponderMove={selectNearestPoint}>
          <View style={[styles.plot, { height }]}>
            {[0, 0.5, 1].map((fraction) => (
              <View
                key={fraction}
                pointerEvents="none"
                style={[
                  styles.gridLine,
                  {
                    top: PADDING_Y + fraction * innerHeight,
                    backgroundColor: theme.border,
                  },
                ]}
              />
            ))}

            {plotWidth > 0 ? (
              <>
                {secondarySegments.map((segment) => (
                  <SegmentLine key={`ct2-${segment.key}`} segment={segment} color={color2} />
                ))}
                {primarySegments.map((segment) => (
                  <SegmentLine key={`ct1-${segment.key}`} segment={segment} color={color} />
                ))}
                {selectedPoint && selectedIndex !== null ? (
                  <>
                    <View
                      pointerEvents="none"
                      style={[
                        styles.cursor,
                        { left: xFor(selectedIndex), backgroundColor: theme.textSecondary },
                      ]}
                    />
                    {isNumber(selectedPoint.value) ? (
                      <View
                        pointerEvents="none"
                        style={[
                          styles.selectedDot,
                          {
                            left: xFor(selectedIndex) - DOT_RADIUS - 2,
                            top: yFor(selectedPoint.value) - DOT_RADIUS - 2,
                            backgroundColor: color,
                            borderColor: theme.backgroundElement,
                          },
                        ]}
                      />
                    ) : null}
                  </>
                ) : null}
                {dotsVisible
                  ? points.map((point, index) => (
                      <Fragment key={`dot-${index}`}>
                        {isNumber(point.secondaryValue) ? (
                          <View
                            pointerEvents="none"
                            style={[
                              styles.dot,
                              {
                                left: xFor(index) - DOT_RADIUS,
                                top: yFor(point.secondaryValue) - DOT_RADIUS,
                                backgroundColor: color2,
                              },
                            ]}
                          />
                        ) : null}
                        {isNumber(point.value) ? (
                          <View
                            pointerEvents="none"
                            style={[
                              styles.dot,
                              {
                                left: xFor(index) - DOT_RADIUS,
                                top: yFor(point.value) - DOT_RADIUS,
                                backgroundColor: color,
                              },
                            ]}
                          />
                        ) : null}
                      </Fragment>
                    ))
                  : null}
              </>
            ) : null}
          </View>
        </View>
      </View>

      {showLabels ? (
        <View style={styles.labelRow}>
          <View style={styles.yAxisSpacer} />
          <View style={styles.xLabels}>
            <ThemedText
              themeColor="textSecondary"
              maxFontSizeMultiplier={1.25}
              style={styles.tickText}>
              {labelFor(first)}
            </ThemedText>
            {count > 2 ? (
              <ThemedText
                themeColor="textSecondary"
                maxFontSizeMultiplier={1.25}
                style={styles.tickText}>
                {labelFor(middle)}
              </ThemedText>
            ) : null}
            <ThemedText
              themeColor="textSecondary"
              maxFontSizeMultiplier={1.25}
              style={styles.tickText}>
              {labelFor(last)}
            </ThemedText>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    gap: Spacing.two,
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.three,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.one,
  },
  legendLine: {
    width: 14,
    height: 3,
    borderRadius: 999,
  },
  legendSpacer: {
    flexGrow: 1,
  },
  selection: {
    alignSelf: 'flex-start',
    borderRadius: 8,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    gap: 1,
  },
  selectionValues: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  chartRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  yAxis: {
    width: Y_AXIS_WIDTH,
    position: 'relative',
  },
  yLabel: {
    position: 'absolute',
    left: 0,
    width: Y_AXIS_WIDTH,
    textAlign: 'right',
  },
  tickText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  plotArea: {
    flex: 1,
  },
  plot: {
    position: 'relative',
    width: '100%',
  },
  gridLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
  },
  cursor: {
    position: 'absolute',
    top: PADDING_Y,
    bottom: PADDING_Y,
    width: StyleSheet.hairlineWidth,
    opacity: 0.65,
  },
  dot: {
    position: 'absolute',
    width: DOT_RADIUS * 2,
    height: DOT_RADIUS * 2,
    borderRadius: DOT_RADIUS,
  },
  selectedDot: {
    position: 'absolute',
    width: (DOT_RADIUS + 2) * 2,
    height: (DOT_RADIUS + 2) * 2,
    borderRadius: DOT_RADIUS + 2,
    borderWidth: 2,
  },
  labelRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  yAxisSpacer: {
    width: Y_AXIS_WIDTH,
  },
  xLabels: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  empty: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.three,
  },
});
