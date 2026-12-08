/**
 * Plan a staff member's leave: tap days on the calendar (today onwards) to mark / unmark leave.
 * Saved leave days show "On Leave" on the attendance screen on that day, until someone changes it.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Modal, StyleSheet, TouchableOpacity, Pressable, ScrollView } from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius, shadows } from '../../theme/spacing';
import { Icon } from './Icon';
import { Button } from './Button';
import { istToday, addDays } from './MiniCalendarModal';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const nice = (d: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${d}T00:00:00Z`));

interface Props {
  visible: boolean;
  staffName: string;
  /** Leave days already planned (today onwards). */
  initialDates: string[];
  saving?: boolean;
  onSave: (dates: string[]) => void;
  onClose: () => void;
}

export const LeaveCalendarModal: React.FC<Props> = ({ visible, staffName, initialDates, saving, onSave, onClose }) => {
  const today = istToday();
  const lastDay = addDays(today, 365);
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [month, setMonth] = useState(Number(today.slice(5, 7)) - 1);
  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    if (!visible) return;
    setSelected([...initialDates].sort());
    const first = initialDates.length ? [...initialDates].sort()[0] : today;
    setYear(Number(first.slice(0, 4)));
    setMonth(Number(first.slice(5, 7)) - 1);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const cells = useMemo(() => {
    const firstDow = new Date(Date.UTC(year, month, 1)).getUTCDay();
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const out: (number | null)[] = Array(firstDow).fill(null);
    for (let d = 1; d <= days; d++) out.push(d);
    while (out.length % 7) out.push(null);
    return out;
  }, [year, month]);

  const shift = (delta: number) => {
    const m = month + delta;
    setYear(year + Math.floor(m / 12));
    setMonth(((m % 12) + 12) % 12);
  };
  const prevBlocked = ymd(year, month, 1) <= today.slice(0, 8) + '01';
  const nextBlocked = ymd(month === 11 ? year + 1 : year, (month + 1) % 12, 1) > lastDay;

  const toggle = (date: string) =>
    setSelected((cur) => (cur.includes(date) ? cur.filter((d) => d !== date) : [...cur, date].sort()));

  const sorted = [...selected].sort();

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.card} onPress={() => {}}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Leave: {staffName}</Text>
              <Text style={styles.subtitle}>Tap days to mark or unmark leave.</Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Icon name="x" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <View style={styles.countBox}>
            <Text style={styles.countNum}>{sorted.length}</Text>
            <Text style={styles.countLabel}>{sorted.length === 1 ? 'day of leave' : 'days of leave'} planned</Text>
          </View>

          <View style={styles.monthRow}>
            <TouchableOpacity onPress={() => shift(-1)} disabled={prevBlocked} style={[styles.navBtn, prevBlocked && { opacity: 0.3 }]}>
              <Icon name="chevron-left" size={20} color={colors.primaryNavy} />
            </TouchableOpacity>
            <Text style={styles.monthText}>
              {MONTHS[month]} {year}
            </Text>
            <TouchableOpacity onPress={() => shift(1)} disabled={nextBlocked} style={[styles.navBtn, nextBlocked && { opacity: 0.3 }]}>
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
              const disabled = date < today || date > lastDay;
              const isLeave = selected.includes(date);
              return (
                <TouchableOpacity key={date} style={styles.cell} disabled={disabled} onPress={() => toggle(date)}>
                  <View style={[styles.day, date === today && styles.today, isLeave && styles.leaveDay]}>
                    <Text style={[styles.dayText, disabled && styles.dayDisabled, isLeave && styles.leaveText]}>{d}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}
          </View>

          {sorted.length ? (
            <ScrollView style={styles.listBox} contentContainerStyle={{ gap: 2 }}>
              {sorted.map((d) => (
                <View key={d} style={styles.listRow}>
                  <Icon name="calendar" size={12} color={colors.warning} />
                  <Text style={styles.listText}>{nice(d)}</Text>
                  <TouchableOpacity onPress={() => toggle(d)} hitSlop={8}>
                    <Icon name="x" size={14} color={colors.textMuted} />
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>
          ) : (
            <Text style={styles.emptyText}>No leave planned.</Text>
          )}

          <View style={styles.footer}>
            {sorted.length ? (
              <TouchableOpacity onPress={() => setSelected([])} style={styles.clearBtn}>
                <Text style={styles.clearText}>Clear all</Text>
              </TouchableOpacity>
            ) : (
              <View />
            )}
            <Button title="Save Leave" size="sm" onPress={() => onSave(sorted)} loading={saving} disabled={saving} />
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.5)', alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  card: { width: '100%', maxWidth: 400, backgroundColor: colors.surface, borderRadius: borderRadius.lg, padding: spacing.lg, ...shadows.lg },
  header: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: spacing.sm },
  title: { ...typography.bodySemiBold, color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary },
  countBox: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.xs,
    backgroundColor: colors.warningLight,
    borderRadius: borderRadius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    marginBottom: spacing.sm,
  },
  countNum: { ...typography.h3, color: colors.warning },
  countLabel: { ...typography.captionMedium, color: colors.warning },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs },
  navBtn: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surfaceSubtle },
  monthText: { ...typography.bodySemiBold, color: colors.primaryNavy },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  weekday: { width: `${100 / 7}%`, textAlign: 'center', ...typography.captionMedium, color: colors.textMuted, paddingVertical: 2 },
  cell: { width: `${100 / 7}%`, aspectRatio: 1, alignItems: 'center', justifyContent: 'center' },
  day: { width: 34, height: 34, borderRadius: 17, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  today: { borderWidth: 1.5, borderColor: colors.accentBlue },
  leaveDay: { backgroundColor: colors.warning, borderColor: colors.warning },
  dayText: { ...typography.body, color: colors.textPrimary },
  dayDisabled: { color: colors.border },
  leaveText: { color: colors.textInverse, fontWeight: '700' },
  listBox: { maxHeight: 96, marginTop: spacing.sm },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  listText: { ...typography.caption, color: colors.textPrimary, flex: 1 },
  emptyText: { ...typography.caption, color: colors.textMuted, marginTop: spacing.sm },
  footer: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: spacing.md },
  clearBtn: { paddingVertical: spacing.xs, paddingHorizontal: spacing.sm },
  clearText: { ...typography.captionMedium, color: colors.error },
});

export default LeaveCalendarModal;
