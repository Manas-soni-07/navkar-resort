/**
 * Small month calendar in a popup. Dates are plain 'YYYY-MM-DD' strings (Indian calendar day).
 * Days after `maxDate` are greyed out and cannot be picked.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Modal, StyleSheet, TouchableOpacity, Pressable } from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius, shadows } from '../../theme/spacing';
import { Icon } from './Icon';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;

/** Today's date in India as YYYY-MM-DD. */
export function istToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
    new Date()
  );
}

/** 'YYYY-MM-DD' shifted by n days. */
export function addDays(date: string, n: number): string {
  const t = Date.parse(`${date}T00:00:00Z`) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** '2026-11-25' -> 'Wed, 25 Nov 2026' */
export function formatDayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

interface Props {
  visible: boolean;
  value: string;
  maxDate?: string;
  title?: string;
  onSelect: (date: string) => void;
  onClose: () => void;
}

export const MiniCalendarModal: React.FC<Props> = ({ visible, value, maxDate, title, onSelect, onClose }) => {
  const [year, setYear] = useState(Number(value.slice(0, 4)));
  const [month, setMonth] = useState(Number(value.slice(5, 7)) - 1);

  useEffect(() => {
    if (visible) {
      setYear(Number(value.slice(0, 4)));
      setMonth(Number(value.slice(5, 7)) - 1);
    }
  }, [visible, value]);

  const cells = useMemo(() => {
    const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const out: (number | null)[] = Array(first).fill(null);
    for (let d = 1; d <= days; d++) out.push(d);
    while (out.length % 7) out.push(null);
    return out;
  }, [year, month]);

  const today = istToday();
  const shift = (delta: number) => {
    const m = month + delta;
    setYear(year + Math.floor(m / 12));
    setMonth(((m % 12) + 12) % 12);
  };
  const nextBlocked = !!maxDate && ymd(month === 11 ? year + 1 : year, (month + 1) % 12, 1) > maxDate;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => {}}>
          <Text style={styles.title}>{title || 'Choose a date'}</Text>
          <View style={styles.monthRow}>
            <TouchableOpacity onPress={() => shift(-1)} hitSlop={12} style={styles.navBtn}>
              <Icon name="chevron-left" size={20} color={colors.primaryNavy} />
            </TouchableOpacity>
            <Text style={styles.monthText}>
              {MONTHS[month]} {year}
            </Text>
            <TouchableOpacity
              onPress={() => shift(1)}
              hitSlop={12}
              style={[styles.navBtn, nextBlocked && { opacity: 0.3 }]}
              disabled={nextBlocked}
            >
              <Icon name="chevron-right" size={20} color={colors.primaryNavy} />
            </TouchableOpacity>
          </View>

          <View style={styles.grid}>
            {WEEKDAYS.map((w, i) => (
              <Text key={`w${i}`} style={styles.weekday}>
                {w}
              </Text>
            ))}
            {cells.map((d, i) => {
              if (d === null) return <View key={`e${i}`} style={styles.cell} />;
              const date = ymd(year, month, d);
              const disabled = !!maxDate && date > maxDate;
              const selected = date === value;
              const isToday = date === today;
              return (
                <TouchableOpacity
                  key={date}
                  style={styles.cell}
                  disabled={disabled}
                  onPress={() => {
                    onSelect(date);
                    onClose();
                  }}
                >
                  <View style={[styles.dayBubble, isToday && styles.todayBubble, selected && styles.selectedBubble]}>
                    <Text
                      style={[
                        styles.dayText,
                        disabled && styles.dayDisabled,
                        isToday && styles.todayText,
                        selected && styles.selectedText,
                      ]}
                    >
                      {d}
                    </Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={styles.footer}>
            <TouchableOpacity
              onPress={() => {
                onSelect(today);
                onClose();
              }}
              style={styles.footerBtn}
            >
              <Text style={styles.footerPrimary}>Today</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={onClose} style={styles.footerBtn}>
              <Text style={styles.footerText}>Close</Text>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.5)', alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  card: { width: '100%', maxWidth: 380, backgroundColor: colors.surface, borderRadius: borderRadius.lg, padding: spacing.lg, ...shadows.lg },
  title: { ...typography.bodySemiBold, color: colors.textPrimary, marginBottom: spacing.sm },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  navBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceSubtle },
  monthText: { ...typography.bodySemiBold, color: colors.primaryNavy },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  weekday: { width: `${100 / 7}%`, textAlign: 'center', ...typography.captionMedium, color: colors.textMuted, paddingVertical: spacing.xs },
  cell: { width: `${100 / 7}%`, aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  dayBubble: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  todayBubble: { borderWidth: 1.5, borderColor: colors.accentBlue },
  selectedBubble: { backgroundColor: colors.primaryNavy, borderColor: colors.primaryNavy },
  dayText: { ...typography.body, color: colors.textPrimary },
  dayDisabled: { color: colors.border },
  todayText: { color: colors.accentBlue, fontWeight: '700' },
  selectedText: { color: colors.textInverse, fontWeight: '700' },
  footer: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.md },
  footerBtn: { paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
  footerPrimary: { ...typography.bodySemiBold, color: colors.accentBlue },
  footerText: { ...typography.bodySemiBold, color: colors.textSecondary },
});

export default MiniCalendarModal;
