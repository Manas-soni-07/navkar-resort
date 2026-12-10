/**
 * Choose the actual rooms an advance / event booking holds.
 * Free rooms for the dates can be tapped; rooms already taken are shown greyed out with the reason,
 * so staff can see at a glance which rooms are busy and which are vacant.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Modal, StyleSheet, TouchableOpacity, ScrollView, useWindowDimensions, Alert } from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius, shadows } from '../../theme/spacing';
import { Icon } from './Icon';
import { Button } from './Button';
import { useHotel } from '../../hooks/useHotel';
import { floorLabel } from '../../utils/formatters';
import { hotelService } from '../../services/hotelService';
import type { Room } from '../../types/hotel';

interface Props {
  visible: boolean;
  title: string;
  subtitle?: string;
  hotelId: string;
  checkInDate: string;
  checkOutDate: string;
  /** The booking being edited (its own rooms count as free). */
  excludeBookingId?: string;
  initialSelected?: string[];
  /** How many rooms the booking needs (for the counter and Auto-pick). */
  needed?: number;
  preferCategory?: string;
  saving?: boolean;
  saveLabel?: string;
  onSave: (roomIds: string[]) => void;
  onClose: () => void;
}

const byNumber = (a: Room, b: Room) =>
  (a.floor ?? 1) - (b.floor ?? 1) || (parseInt(a.roomNumber, 10) || 0) - (parseInt(b.roomNumber, 10) || 0) || a.roomNumber.localeCompare(b.roomNumber);

export const RoomPickerModal: React.FC<Props> = ({
  visible,
  title,
  subtitle,
  hotelId,
  checkInDate,
  checkOutDate,
  excludeBookingId,
  initialSelected,
  needed,
  preferCategory,
  saving,
  saveLabel,
  onSave,
  onClose,
}) => {
  const { rooms, bookings, isRoomAvailable, todayStr } = useHotel();
  const { height } = useWindowDimensions();
  const [selected, setSelected] = useState<string[]>([]);

  const hotelRooms = useMemo(() => rooms.filter((r) => r.hotelId === hotelId).sort(byNumber), [rooms, hotelId]);

  // Which rooms can be chosen for these dates: rooms nobody else holds. The booking's own rooms are
  // checked too (excludeBookingId only ignores the booking itself): one of them may still have a
  // guest who has not been checked out, and the server would refuse it.
  const freeIds = useMemo(
    () =>
      new Set(
        hotelRooms.filter((r) => isRoomAvailable(r.id, checkInDate, checkOutDate, excludeBookingId)).map((r) => r.id)
      ),
    [hotelRooms, isRoomAvailable, checkInDate, checkOutDate, excludeBookingId]
  );

  // Start from the booking's rooms that are still free. A room someone else holds now is left out
  // (it shows as Occupied / Booked), so a free one can be chosen in its place (or use Auto-pick).
  useEffect(() => {
    if (visible) setSelected((initialSelected || []).filter((id) => freeIds.has(id)));
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const floors = useMemo(() => {
    const groups: { floor: number; rooms: Room[] }[] = [];
    hotelRooms.forEach((r) => {
      const f = r.floor ?? 1;
      const g = groups.find((x) => x.floor === f);
      if (g) g.rooms.push(r);
      else groups.push({ floor: f, rooms: [r] });
    });
    return groups;
  }, [hotelRooms]);

  // A selected room can always be removed; only a free room can be added.
  const toggle = (id: string) =>
    setSelected((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : freeIds.has(id) ? [...cur, id] : cur));

  // Fewer rooms than the booking has: ask first, so a room is never dropped by accident.
  const save = () => {
    if (needed && selected.length < needed) {
      Alert.alert(
        'Fewer Rooms',
        `This booking has ${needed} rooms and ${selected.length} ${selected.length === 1 ? 'is' : 'are'} chosen. ` +
          `Save it with ${selected.length} ${selected.length === 1 ? 'room' : 'rooms'}, or go back and choose ${needed - selected.length} more (Auto-pick fills them).`,
        [
          { text: 'Choose More', style: 'cancel' },
          { text: `Save ${selected.length}`, onPress: () => onSave(selected) },
        ]
      );
      return;
    }
    onSave(selected);
  };

  /** Fill up to `needed` with free rooms, in board order. */
  const autoPick = () => {
    const target = needed || selected.length || 1;
    const free = hotelRooms.filter((r) => freeIds.has(r.id) && !selected.includes(r.id));
    const extra = free.slice(0, Math.max(0, target - selected.length)).map((r) => r.id);
    setSelected([...selected, ...extra]);
  };

  const freeCount = freeIds.size;
  // Why a room can't be chosen: a checked-in guest has it (Occupied) or a booking holds it (Booked).
  const reasonById = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of bookings) {
      if (b.id === excludeBookingId) continue;
      const range = hotelService.heldRange(b, todayStr);
      if (!range || !(checkInDate < range[1] && checkOutDate > range[0])) continue;
      for (const id of hotelService.roomsOf(b)) {
        if (m.get(id) !== 'Occupied') m.set(id, b.status === 'checked_in' ? 'Occupied' : 'Booked');
      }
    }
    return m;
  }, [bookings, todayStr, checkInDate, checkOutDate, excludeBookingId]);
  const reason = (r: Room) => reasonById.get(r.id) || 'Booked';

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { paddingTop: Math.max(16, Math.round(height * 0.05)) }]}>
        <View style={[styles.card, { height: Math.round(height * 0.86) }]}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{title}</Text>
              <Text style={styles.subtitle}>
                {subtitle ? `${subtitle} • ` : ''}
                {checkInDate} → {checkOutDate}
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={12}>
              <Icon name="x" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <View style={styles.counterRow}>
            <Text style={styles.counter}>
              Selected <Text style={styles.counterStrong}>{selected.length}</Text>
              {needed ? ` of ${needed}` : ''} • {freeCount} free for these dates
            </Text>
          </View>
          <View style={styles.toolsRow}>
            <TouchableOpacity style={styles.toolBtn} onPress={autoPick}>
              <Icon name="check-circle" size={14} color={colors.accentBlue} />
              <Text style={styles.toolText}>{needed ? `Auto-pick ${needed}` : 'Auto-pick'}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.toolBtn} onPress={() => setSelected([])}>
              <Icon name="x" size={14} color={colors.textSecondary} />
              <Text style={[styles.toolText, { color: colors.textSecondary }]}>Clear</Text>
            </TouchableOpacity>
          </View>

          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: spacing.md }}>
            {floors.map((g) => (
              <View key={g.floor} style={{ marginBottom: spacing.md }}>
                <Text style={styles.floorTitle}>{floorLabel(g.floor)}</Text>
                <View style={styles.grid}>
                  {g.rooms.map((r) => {
                    const isFree = freeIds.has(r.id);
                    const isSel = selected.includes(r.id);
                    return (
                      <TouchableOpacity
                        key={r.id}
                        disabled={!isFree && !isSel}
                        onPress={() => toggle(r.id)}
                        style={[styles.chip, !isFree && styles.chipBusy, isSel && styles.chipSelected]}
                      >
                        <Text style={[styles.chipNum, !isFree && styles.chipNumBusy, isSel && styles.chipNumSelected]}>
                          {r.roomNumber}
                        </Text>
                        <Text style={[styles.chipSub, isSel && styles.chipSubSelected]} numberOfLines={1}>
                          {isFree ? 'Free' : reason(r)}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            ))}
          </ScrollView>

          <Button
            title={saveLabel || `Save ${selected.length} ${selected.length === 1 ? 'Room' : 'Rooms'}`}
            onPress={save}
            loading={saving}
            disabled={saving || selected.length === 0}
            style={{ marginTop: spacing.sm }}
          />
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.6)', paddingHorizontal: spacing.md, justifyContent: 'flex-start' },
  card: { backgroundColor: colors.surface, borderRadius: borderRadius.lg, padding: spacing.lg, ...shadows.lg },
  header: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: spacing.sm },
  title: { ...typography.h4, color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  counterRow: { marginBottom: spacing.xs },
  counter: { ...typography.caption, color: colors.textSecondary },
  counterStrong: { ...typography.captionBold, color: colors.primaryNavy },
  toolsRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm },
  toolBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSubtle,
  },
  toolText: { ...typography.captionMedium, color: colors.accentBlue },
  floorTitle: { ...typography.captionBold, color: colors.primaryNavy, marginBottom: spacing.xs },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  chip: {
    width: '23.5%',
    paddingVertical: spacing.sm,
    paddingHorizontal: 4,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
  },
  chipBusy: { backgroundColor: colors.surfaceSubtle, borderColor: colors.borderLight },
  chipSelected: { backgroundColor: colors.primaryNavy, borderColor: colors.primaryNavy },
  chipNum: { ...typography.bodySemiBold, color: colors.textPrimary },
  chipNumBusy: { color: colors.textMuted, textDecorationLine: 'line-through' },
  chipNumSelected: { color: colors.textInverse },
  chipSub: { fontSize: 10, color: colors.textSecondary },
  chipSubSelected: { color: '#CBD5E1' },
});

export default RoomPickerModal;
