/**
 * Edit a booking that is not closed yet (arriving, in house or an advance / event booking):
 * guest name and phone, guests, dates and amounts. Amounts are exactly what staff enter
 * (GST included); the server checks that the booking's rooms are free for new dates.
 * Rooms are changed with the booking's "Change Rooms" / "Reassign Room" button.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, Modal, StyleSheet, TouchableOpacity, ScrollView, Alert, Keyboard, useWindowDimensions } from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius, shadows } from '../../theme/spacing';
import { Icon } from './Icon';
import { Button } from './Button';
import { Input } from './Input';
import { useHotel } from '../../hooks/useHotel';
import { formatCurrency, bookingRoomsLabel } from '../../utils/formatters';
import type { Booking } from '../../types/hotel';

interface Props {
  booking: Booking | null;
  onClose: () => void;
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const amountOf = (s: string) => {
  const t = String(s ?? '').replace(/[,\s₹]/g, '');
  return t === '' ? NaN : Number(t);
};

export const BookingEditModal: React.FC<Props> = ({ booking, onClose }) => {
  const { updateBooking, todayStr } = useHotel();
  const { height } = useWindowDimensions();
  const [eventName, setEventName] = useState('');
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [guests, setGuests] = useState('');
  const [checkIn, setCheckIn] = useState('');
  const [checkOut, setCheckOut] = useState('');
  const [total, setTotal] = useState('');
  const [advance, setAdvance] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [keyboard, setKeyboard] = useState(0);

  useEffect(() => {
    if (!booking) return;
    setEventName(booking.eventName || '');
    setGuestName(booking.guestName || '');
    setGuestPhone(booking.guestPhone || '');
    setGuests(String(booking.numberOfGuests || 1));
    setCheckIn(booking.checkInDate);
    setCheckOut(booking.checkOutDate);
    setTotal(String(booking.totalAmount ?? 0));
    setAdvance(String(booking.depositPaid ?? 0));
    setNotes(booking.specialRequests || '');
  }, [booking]);

  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => setKeyboard(e.endCoordinates?.height || 0));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboard(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  if (!booking) return null;
  const isEvent = booking.bookingType === 'event';
  const inHouse = booking.status === 'checked_in';
  const topGap = Math.max(16, Math.round(height * 0.05));
  const cardHeight = Math.round(
    keyboard > 0 ? Math.max(260, Math.min(height * 0.86, height - keyboard - topGap - 16)) : height * 0.86
  );

  const t = amountOf(total);
  const a = advance.trim() === '' ? 0 : amountOf(advance);
  const balance = Number.isFinite(t) && Number.isFinite(a) ? Math.max(0, t - a) : 0;
  const payLabel = !Number.isFinite(t) ? '' : a >= t ? 'PAID' : a > 0 ? 'PARTIAL' : 'UNPAID';

  const handleSave = async () => {
    if (saving) return;
    if (isEvent && !eventName.trim()) return Alert.alert('Required', 'Enter the event name.');
    if (!guestName.trim()) return Alert.alert('Required', 'Enter the guest name.');
    const g = parseInt(guests, 10);
    if (!Number.isInteger(g) || g < 1) return Alert.alert('Check Guests', 'Enter the number of guests (1 or more).');
    if (!isDate(checkIn) || !isDate(checkOut)) return Alert.alert('Check Dates', 'Enter dates as YYYY-MM-DD.');
    if (checkOut <= checkIn) return Alert.alert('Check Dates', 'Check-out must be at least one day after check-in.');
    if (inHouse && checkIn > todayStr) {
      return Alert.alert('Check Dates', 'This guest is already checked in, so the check-in date cannot be after today.');
    }
    if (!Number.isFinite(t) || t < 0) return Alert.alert('Check Amount', 'Enter the total amount.');
    if (!Number.isFinite(a) || a < 0) return Alert.alert('Check Amount', 'Enter a valid advance amount (or 0).');
    if (a > t) return Alert.alert('Check Amount', 'The advance cannot be more than the total amount.');

    setSaving(true);
    const r = await updateBooking(booking.id, {
      ...(isEvent ? { eventName: eventName.trim() } : {}),
      guestName: guestName.trim(),
      guestPhone: guestPhone.trim(),
      numberOfGuests: g,
      checkInDate: checkIn,
      checkOutDate: checkOut,
      totalAmount: t,
      depositPaid: a,
      notes,
    });
    setSaving(false);
    if (!r.ok) {
      Alert.alert('Not Saved', r.message || 'Could not save the changes. Please try again.');
      return;
    }
    onClose();
    Alert.alert('Booking Updated', `${isEvent ? eventName.trim() : guestName.trim()}: changes saved.`);
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={() => !saving && onClose()}>
      <View style={[styles.backdrop, { paddingTop: topGap }]}>
        <View style={[styles.card, { height: cardHeight }]}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Edit Booking</Text>
              <Text style={styles.subtitle} numberOfLines={2}>
                {booking.bookingReference} • {bookingRoomsLabel(booking)}
                {inHouse ? ' • In house' : ''}
              </Text>
            </View>
            <TouchableOpacity onPress={() => !saving && onClose()} hitSlop={12}>
              <Icon name="x" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {isEvent ? <Input label="Event Name *" value={eventName} onChangeText={setEventName} /> : null}
            <Input label={isEvent ? 'Host Name *' : 'Guest Name *'} value={guestName} onChangeText={setGuestName} />
            <View style={styles.row}>
              <Input
                label="Mobile Number"
                value={guestPhone}
                onChangeText={setGuestPhone}
                keyboardType="phone-pad"
                containerStyle={styles.wide}
              />
              <Input label="Guests" value={guests} onChangeText={setGuests} keyboardType="numeric" containerStyle={styles.narrow} />
            </View>
            <View style={styles.row}>
              <Input label="Check-in (YYYY-MM-DD)" value={checkIn} onChangeText={setCheckIn} containerStyle={styles.half} />
              <Input label="Check-out (YYYY-MM-DD)" value={checkOut} onChangeText={setCheckOut} containerStyle={styles.half} />
            </View>
            <View style={styles.row}>
              <Input
                label={isEvent ? 'Event Amount (₹) *' : 'Total Amount (₹) *'}
                value={total}
                onChangeText={setTotal}
                keyboardType="numeric"
                containerStyle={styles.half}
              />
              <Input
                label="Advance Paid (₹)"
                value={advance}
                onChangeText={setAdvance}
                keyboardType="numeric"
                containerStyle={styles.half}
              />
            </View>
            {payLabel ? (
              <View style={styles.moneyBox}>
                <Text style={styles.moneyText}>
                  Balance due: <Text style={styles.moneyStrong}>{formatCurrency(balance)}</Text> • {payLabel}
                </Text>
                <Text style={styles.moneyHint}>The amount you enter is the final amount (GST included).</Text>
              </View>
            ) : null}
            <Input label="Notes" value={notes} onChangeText={setNotes} multiline />
            <Button
              title={saving ? 'Saving…' : 'Save Changes'}
              onPress={handleSave}
              loading={saving}
              disabled={saving}
              variant="primary"
              size="lg"
              style={{ marginTop: spacing.sm }}
            />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'flex-start', paddingHorizontal: spacing.md },
  card: {
    backgroundColor: colors.surface,
    borderRadius: borderRadius.xl,
    overflow: 'hidden',
    ...shadows.lg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  title: { ...typography.h4, color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  body: { padding: spacing.lg, paddingBottom: spacing.xl },
  row: { flexDirection: 'row', gap: spacing.sm },
  half: { flex: 1 },
  wide: { flex: 2 },
  narrow: { flex: 1 },
  moneyBox: {
    backgroundColor: colors.primaryTint,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  moneyText: { ...typography.caption, color: colors.primaryNavy },
  moneyStrong: { fontWeight: '800' },
  moneyHint: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
});
