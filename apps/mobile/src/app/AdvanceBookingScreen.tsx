/**
 * ResortOS - Advance Booking & Event Room Allocation Module
 * Reservations for later dates: room bookings and event bookings. Only bookings that have not
 * checked in yet are listed here (walk-ins and guests in house are on Check-In & Check-Out).
 * An event books only the rooms chosen for it; the other rooms stay free for normal bookings.
 * Amounts are exactly what staff type (GST included); nothing comes from room rates.
 */

import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  SafeAreaView,
  Modal,
  Alert,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { colors } from '../theme/colors';
import { typography } from '../theme/typography';
import { spacing, borderRadius, shadows } from '../theme/spacing';
import { useNavigation } from '../hooks/useNavigation';
import { useHotel } from '../hooks/useHotel';
import { Header } from '../components/common/Header';
import { Card } from '../components/common/Card';
import { Input } from '../components/common/Input';
import { Badge } from '../components/common/Badge';
import { Icon } from '../components/common/Icon';
import { Button } from '../components/common/Button';
import { formatCurrency, formatDate, formatClock } from '../utils/formatters';
import { istToday, addDays } from '../components/common/MiniCalendarModal';
import { RoomPickerModal } from '../components/common/RoomPickerModal';
import { BookingEditModal } from '../components/common/BookingEditModal';
import { GST_PERCENT_LABEL } from '../config/tax';
import { hotelService } from '../services/hotelService';
import { Booking } from '../types/hotel';

/** An amount as typed: null when empty, NaN when not a number. Commas, spaces and ₹ are ignored. */
const readAmount = (text: string): number | null => {
  const t = String(text ?? '').replace(/[,\s₹]/g, '');
  return t === '' ? null : Number(t);
};
const isDateText = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));

export const AdvanceBookingScreen: React.FC = () => {
  const { goBack, params } = useNavigation();
  const {
    bookings,
    rooms,
    selectedHotel,
    createBooking,
    cancelBooking,
    setBookingRooms,
    todayStr,
  } = useHotel();

  const hotelCheckIn = formatClock(selectedHotel.checkInTime, '12:00 PM');
  const hotelCheckOut = formatClock(selectedHotel.checkOutTime, '11:00 AM');
  const hotelRoomCount = rooms.filter((r) => r.hotelId === selectedHotel.id).length || selectedHotel.totalRooms || 0;
  const nightsBetween = (a: string, b: string) => {
    const n = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
    return Number.isFinite(n) ? n : 0;
  };

  // Mode: 'normal' vs 'event'
  // Opened for one booking (tapped on the dashboard calendar): its tab opens with that booking alone
  // shown and its name in the search box. Clearing the search or switching tabs shows every booking.
  const focusId = typeof params?.bookingId === 'string' ? params.bookingId : null;
  const focusLabel = typeof params?.focusLabel === 'string' && params.focusLabel ? params.focusLabel : null;
  const [activeTab, setActiveTab] = useState<'normal' | 'event'>(params?.initialTab === 'event' ? 'event' : 'normal');
  const [searchQuery, setSearchQuery] = useState(focusId && focusLabel ? focusLabel : '');
  const focusOn = focusId && focusLabel && searchQuery === focusLabel ? focusId : null;
  const switchTab = (tab: 'normal' | 'event') => {
    setActiveTab(tab);
    if (focusOn) setSearchQuery('');
  };
  const [showAddModal, setShowAddModal] = useState(false);

  // Form states
  const [bookingType, setBookingType] = useState<'normal' | 'event'>('normal');
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('+91 ');
  const [guestEmail, setGuestEmail] = useState('');
  const [checkInDate, setCheckInDate] = useState(istToday());
  const [checkOutDate, setCheckOutDate] = useState(addDays(istToday(), 1));
  const [adults, setAdults] = useState('2');
  const [totalRoomsCount, setTotalRoomsCount] = useState('1');
  // Total for the booking / event and the advance, exactly as typed (GST included).
  const [totalAmount, setTotalAmount] = useState('');
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'UPI' | 'Card'>('UPI');
  const [specialNotes, setSpecialNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [eventName, setEventName] = useState('');

  // Rooms for a new booking: null = the server picks the first free rooms (in board order).
  const [formRoomIds, setFormRoomIds] = useState<string[] | null>(null);
  const [showFormPicker, setShowFormPicker] = useState(false);
  // Change the rooms of an existing booking / edit its details
  const [roomsTarget, setRoomsTarget] = useState<Booking | null>(null);
  const [savingRooms, setSavingRooms] = useState(false);
  const [editTarget, setEditTarget] = useState<Booking | null>(null);

  // Advance bookings = not checked in yet (confirmed / pending). Walk-ins and guests in house
  // are on Check-In & Check-Out; checked-out and cancelled bookings are closed.
  const filteredBookings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bookings
      .filter((b) => {
        if (b.status !== 'confirmed' && b.status !== 'pending') return false;
        const isEvent = b.bookingType === 'event' || Boolean(b.eventName);
        if (activeTab === 'normal' && isEvent) return false;
        if (activeTab === 'event' && !isEvent) return false;
        if (focusOn) return b.id === focusOn;
        return (
          !q ||
          (b.guestName || '').toLowerCase().includes(q) ||
          (b.bookingReference || '').toLowerCase().includes(q) ||
          (b.guestPhone || '').includes(q) ||
          (b.eventName || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.checkInDate.localeCompare(b.checkInDate) || (a.createdAt || '').localeCompare(b.createdAt || ''));
  }, [bookings, activeTab, searchQuery, focusOn]);

  // The amounts typed and the payment status that follows from them.
  const formMoney = useMemo(() => {
    const total = readAmount(totalAmount);
    const advance = readAmount(advanceAmount) ?? 0;
    const totalOk = total !== null && Number.isFinite(total) && total >= 0;
    const advanceOk = Number.isFinite(advance) && advance >= 0;
    const status: 'paid' | 'partial' | 'unpaid' | null =
      !totalOk || !advanceOk ? null : advance >= (total as number) ? 'paid' : advance > 0 ? 'partial' : 'unpaid';
    return {
      total: totalOk ? (total as number) : null,
      advance: advanceOk ? advance : null,
      tooMuch: totalOk && advanceOk && advance > (total as number),
      status,
      balance: totalOk && advanceOk ? Math.max(0, (total as number) - advance) : 0,
    };
  }, [totalAmount, advanceAmount]);

  const openAddModal = (type: 'normal' | 'event') => {
    setBookingType(type);
    setGuestName('');
    setGuestPhone('+91 ');
    setGuestEmail('');
    setCheckInDate(istToday());
    setCheckOutDate(addDays(istToday(), 1));
    setAdults('2');
    setTotalRoomsCount('1');
    setTotalAmount('');
    setAdvanceAmount('');
    setPaymentMethod('UPI');
    setSpecialNotes('');
    setEventName('');
    setFormRoomIds(null);
    setShowAddModal(true);
  };

  const handleCreateBooking = async () => {
    if (submitting) return;
    const isEvent = bookingType === 'event';

    if (isEvent && !eventName.trim()) {
      Alert.alert('Required Field', 'Please enter the event name.');
      return;
    }
    if (!guestName.trim()) {
      Alert.alert('Required Field', isEvent ? 'Please enter the host / customer name.' : 'Please enter the guest name.');
      return;
    }
    const nights = nightsBetween(checkInDate, checkOutDate);
    if (!isDateText(checkInDate) || !isDateText(checkOutDate) || nights < 1) {
      Alert.alert('Check Dates', 'Enter dates as YYYY-MM-DD, with check-out at least one day after check-in.');
      return;
    }
    const chosenRooms = formRoomIds && formRoomIds.length ? formRoomIds : null;
    const roomsBooked = chosenRooms ? chosenRooms.length : parseInt(totalRoomsCount, 10) || 0;
    if (roomsBooked < 1) {
      Alert.alert('Required Field', 'Enter the number of rooms, or choose the rooms.');
      return;
    }
    if (hotelRoomCount > 0 && roomsBooked > hotelRoomCount) {
      Alert.alert('Too Many Rooms', `${selectedHotel.name} has ${hotelRoomCount} rooms. You entered ${roomsBooked}.`);
      return;
    }
    const guests = parseInt(adults, 10);
    if (!Number.isInteger(guests) || guests < 1) {
      Alert.alert('Number of Guests', 'Enter the number of guests (1 or more).');
      return;
    }
    if (formMoney.total === null) {
      Alert.alert('Required Field', isEvent ? 'Enter the event amount (GST included).' : 'Enter the total amount (GST included).');
      return;
    }
    if (formMoney.advance === null) {
      Alert.alert('Advance', 'Enter the advance paid, or leave it empty if nothing was paid.');
      return;
    }
    if (formMoney.tooMuch) {
      Alert.alert('Check Amounts', 'The advance cannot be more than the total amount.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await createBooking({
        ...(chosenRooms ? { roomIds: chosenRooms } : { autoAssignRooms: roomsBooked }),
        hotelId: selectedHotel.id,
        bookingType,
        ...(isEvent ? { eventName: eventName.trim() } : {}),
        guestName: guestName.trim(),
        guestPhone: guestPhone.trim(),
        guestEmail: guestEmail.trim(),
        roomCategory: (isEvent ? 'Event' : 'Room') as any,
        checkInDate,
        checkOutDate,
        nightsCount: nights,
        numberOfGuests: guests,
        totalRooms: roomsBooked,
        status: 'confirmed',
        totalAmount: formMoney.total,
        depositPaid: formMoney.advance,
        advanceAmount: formMoney.advance,
        paymentStatus: formMoney.status || 'unpaid',
        paymentMethod,
        specialRequests: specialNotes,
        roomPrice: 0,
      } as any);

      setShowAddModal(false);
      const numbers: string[] = created?.roomNumbers || [];
      const n = numbers.length || roomsBooked;
      Alert.alert(
        isEvent ? 'Event Booked' : 'Booking Saved',
        `${isEvent ? `${eventName.trim()}: ` : ''}${n} ${n === 1 ? 'room' : 'rooms'} booked from ${checkInDate} to ${checkOutDate}` +
          (numbers.length ? `:\n${numbers.join(', ')}` : '.') +
          (isEvent && hotelRoomCount > n
            ? `\n\nOnly these ${n} rooms are taken by the event. The hotel's other rooms are not blocked and can be booked as usual.`
            : '\n\nThese rooms are no longer offered to anyone else for these dates.')
      );
    } catch (err: any) {
      // The server says exactly which rooms are taken, and by whom.
      Alert.alert(isEvent ? 'Event Not Booked' : 'Booking Not Saved', err?.message || 'Could not save the booking. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const openRoomsPicker = (booking: Booking) => setRoomsTarget(booking);

  const handleSaveRooms = async (roomIds: string[]) => {
    const target = roomsTarget;
    if (!target || savingRooms) return;
    setSavingRooms(true);
    const r = await setBookingRooms(target.id, roomIds);
    setSavingRooms(false);
    if (!r.ok) {
      Alert.alert('Rooms Not Saved', r.message || 'Could not save the rooms. Please try again.');
      return;
    }
    setRoomsTarget(null);
    const nums = r.roomNumbers || [];
    const count = nums.length || roomIds.length;
    const who = target.eventName || target.guestName;
    Alert.alert(
      'Rooms Saved',
      `${count} ${count === 1 ? 'room' : 'rooms'} booked for ${who}` + (nums.length ? `:\n${nums.join(', ')}` : '.')
    );
  };

  /** '101, 102, 103 … +17 more' */
  const roomList = (nums: string[], max = 12) =>
    nums.length <= max ? nums.join(', ') : `${nums.slice(0, max).join(', ')} … +${nums.length - max} more`;

  /** Where a booking stands today: arriving today, late, or its dates have passed (no-show). */
  const arrivalNote = (b: Booking): { label: string; variant: 'warning' | 'error' | 'info' } | null => {
    if (b.checkOutDate <= todayStr) return { label: 'DATES PASSED', variant: 'error' };
    if (b.checkInDate < todayStr) return { label: 'ARRIVAL LATE', variant: 'warning' };
    if (b.checkInDate === todayStr) return { label: 'ARRIVING TODAY', variant: 'info' };
    return null;
  };

  const isEventForm = bookingType === 'event';

  return (
    <SafeAreaView style={styles.safeArea}>
      <Header
        title="Advance Bookings"
        subtitle={selectedHotel.name}
        hotelBadge={selectedHotel.code}
        showBack
        onBack={goBack}
        rightAction={
          <Button
            title={activeTab === 'normal' ? '+ New Booking' : '+ New Event'}
            size="sm"
            variant="primary"
            onPress={() => openAddModal(activeTab)}
          />
        }
      />

      {/* Mode Segmented Tab Switcher */}
      <View style={styles.tabContainer}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'normal' && styles.tabBtnActive]}
          onPress={() => switchTab('normal')}
        >
          <Icon name="calendar" size={16} color={activeTab === 'normal' ? colors.primaryNavy : colors.textSecondary} />
          <Text style={[styles.tabText, activeTab === 'normal' && styles.tabTextActive]}>
            Room Bookings
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'event' && styles.tabBtnActive]}
          onPress={() => switchTab('event')}
        >
          <Icon name="users" size={16} color={activeTab === 'event' ? '#7C3AED' : colors.textSecondary} />
          <Text style={[styles.tabText, activeTab === 'event' && styles.tabTextActiveEvent]}>
            Event Bookings
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Search Bar */}
        <Input
          placeholder={
            activeTab === 'normal'
              ? 'Search guest name, phone or reference...'
              : 'Search event name, customer or contact...'
          }
          value={searchQuery}
          onChangeText={setSearchQuery}
          rightIcon={searchQuery ? 'x' : undefined}
          onRightIconPress={searchQuery ? () => setSearchQuery('') : undefined}
          leftIcon="calendar"
          containerStyle={styles.searchBar}
        />

        {/* Tab Notice */}
        <View style={styles.eventNotice}>
          <Icon name="info" size={16} color="#7C3AED" />
          <Text style={styles.eventNoticeText}>
            {activeTab === 'event'
              ? 'An event books only the rooms you choose. The other rooms are not blocked and can be booked as usual.'
              : 'Bookings that have not checked in yet. Walk-ins and guests in house are on Check-In & Check-Out.'}
          </Text>
        </View>

        {/* Bookings List */}
        <Text style={styles.sectionHeader}>
          {activeTab === 'normal'
            ? `Upcoming Room Bookings (${filteredBookings.length})`
            : `Upcoming Events (${filteredBookings.length})`}
        </Text>

        {filteredBookings.map((b) => {
          const isEvent = b.bookingType === 'event' || Boolean(b.eventName);
          const held = hotelService.roomsOf(b);
          const roomNums = b.roomNumbers && b.roomNumbers.length ? b.roomNumbers : b.roomNumber ? [b.roomNumber] : [];
          const roomsCount = held.length || b.totalRooms || b.allocatedRooms || 1;
          const note = arrivalNote(b);
          const balance = Math.max(0, (b.totalAmount || 0) - (b.depositPaid || 0));

          return (
            <Card key={b.id} padding="lg" variant="elevated" style={styles.bookingCard}>
              <View style={styles.cardHeader}>
                <View style={styles.identityBlock}>
                  {isEvent ? (
                    <>
                      <Text style={styles.eventName}>{b.eventName || 'Event Group Booking'}</Text>
                      <Text style={styles.customerSub}>
                        Host: {b.guestName}
                        {b.guestPhone ? ` • ${b.guestPhone}` : ''}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text style={styles.guestName}>{b.guestName}</Text>
                      <Text style={styles.customerSub}>
                        {b.bookingReference}
                        {b.guestPhone ? ` • ${b.guestPhone}` : ''}
                      </Text>
                    </>
                  )}
                </View>

                <View style={styles.badgeCol}>
                  <Badge label="CONFIRMED" variant="primary" size="sm" />
                  {note ? (
                    <View style={{ marginTop: 4 }}>
                      <Badge label={note.label} variant={note.variant} size="sm" />
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Date & Stay Details */}
              <View style={styles.stayDetails}>
                <View style={styles.stayRow}>
                  <Icon name="clock" size={14} color={colors.textSecondary} />
                  <Text style={styles.stayText}>
                    {formatDate(b.checkInDate)}, {hotelCheckIn} → {formatDate(b.checkOutDate)}, {hotelCheckOut} ({b.nightsCount} {b.nightsCount === 1 ? 'Night' : 'Nights'})
                  </Text>
                </View>
                <View style={styles.stayRow}>
                  <Icon name="bed" size={14} color={colors.primaryNavy} />
                  <Text style={[styles.stayText, { fontWeight: '700', color: colors.primaryNavy }]}>
                    {roomsCount} {roomsCount === 1 ? 'Room' : 'Rooms'} Booked
                    {isEvent && hotelRoomCount > roomsCount ? ` (of ${hotelRoomCount}) • other rooms not blocked` : ''}
                  </Text>
                </View>
                {roomNums.length ? (
                  <Text style={styles.roomListText}>Rooms: {roomList(roomNums)}</Text>
                ) : (
                  <View style={styles.noRoomsWarn}>
                    <Icon name="alert-triangle" size={14} color={colors.warning} />
                    <Text style={styles.noRoomsWarnText}>
                      No room numbers chosen yet. Tap "Choose Rooms" so these rooms are kept for this booking.
                    </Text>
                  </View>
                )}
                <View style={styles.stayRow}>
                  <Icon name="user" size={14} color={colors.textSecondary} />
                  <Text style={styles.stayText}>
                    {b.numberOfGuests || 1} {b.numberOfGuests === 1 ? 'Guest' : 'Guests'}
                  </Text>
                </View>
              </View>

              {/* Financial Breakdown (amounts as entered, GST included) */}
              <View style={styles.financeBox}>
                <View style={styles.financeRow}>
                  <Text style={styles.financeLabel}>{isEvent ? 'Event Amount:' : 'Total Amount:'}</Text>
                  <Text style={styles.financeVal}>{formatCurrency(b.totalAmount)}</Text>
                </View>
                <View style={styles.financeRow}>
                  <Text style={styles.financeLabel}>Advance Paid:</Text>
                  <Text style={[styles.financeVal, { color: '#047857' }]}>
                    {formatCurrency(b.depositPaid)}
                  </Text>
                </View>
                <View style={styles.financeRow}>
                  <Text style={styles.financeLabel}>Balance Due:</Text>
                  <Text style={[styles.financeVal, { color: balance > 0 ? '#DC2626' : '#047857', fontWeight: '800' }]}>
                    {formatCurrency(balance)}
                  </Text>
                </View>
              </View>

              {/* Action Buttons */}
              <View style={styles.actionsRow}>
                <TouchableOpacity style={styles.editBtn} onPress={() => setEditTarget(b)}>
                  <Icon name="edit" size={14} color={colors.primaryNavy} />
                  <Text style={styles.editBtnText}>Edit</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.allocateBtn} onPress={() => openRoomsPicker(b)}>
                  <Icon name="bed" size={14} color="#7C3AED" />
                  <Text style={styles.allocateBtnText}>{held.length ? 'Change Rooms' : 'Choose Rooms'}</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={() => {
                    Alert.alert('Cancel Booking', `Cancel the booking for ${b.eventName || b.guestName}? Its rooms become free.`, [
                      { text: 'No', style: 'cancel' },
                      {
                        text: 'Cancel Booking',
                        style: 'destructive',
                        onPress: () => cancelBooking(b.id),
                      },
                    ]);
                  }}
                >
                  <Text style={styles.cancelBtnText}>Cancel</Text>
                </TouchableOpacity>
              </View>
            </Card>
          );
        })}

        {filteredBookings.length === 0 && (
          <View style={styles.emptyState}>
            <Icon name="calendar" size={36} color={colors.textMuted} />
            <Text style={styles.emptyTitle}>No Upcoming Bookings</Text>
            <Text style={styles.emptyDesc}>
              {searchQuery.trim() ? 'No bookings match your search.' : 'Bookings that have not checked in yet show here.'}
            </Text>
          </View>
        )}
      </ScrollView>

      {/* Add Booking Modal (Normal or Event) */}
      <Modal
        visible={showAddModal}
        animationType="slide"
        transparent
        onRequestClose={() => !submitting && setShowAddModal(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {isEventForm ? 'New Event Booking' : 'New Room Reservation'}
              </Text>
              <TouchableOpacity
                onPress={() => !submitting && setShowAddModal(false)}
                disabled={submitting}
              >
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {isEventForm && (
                <Input
                  label="Event Name *"
                  placeholder="e.g. Singhania Wedding Reception"
                  value={eventName}
                  onChangeText={setEventName}
                />
              )}

              <Input
                label={isEventForm ? 'Primary Customer / Host Name *' : 'Guest Full Name *'}
                placeholder="e.g. Amitabh Sengupta"
                value={guestName}
                onChangeText={setGuestName}
              />

              <Input
                label="Mobile Phone *"
                placeholder="+91 98290 11223"
                value={guestPhone}
                onChangeText={setGuestPhone}
                keyboardType="phone-pad"
              />

              <Input
                label="Email Address (Optional)"
                placeholder="guest@gmail.com"
                value={guestEmail}
                onChangeText={setGuestEmail}
                keyboardType="email-address"
              />

              <View style={styles.halfRow}>
                <Input
                  label={`Check-in (${hotelCheckIn})`}
                  placeholder="YYYY-MM-DD"
                  value={checkInDate}
                  onChangeText={(t) => {
                    setCheckInDate(t);
                    setFormRoomIds(null);
                  }}
                  containerStyle={styles.halfInput}
                />
                <Input
                  label={`Check-out (${hotelCheckOut})`}
                  placeholder="YYYY-MM-DD"
                  value={checkOutDate}
                  onChangeText={(t) => {
                    setCheckOutDate(t);
                    setFormRoomIds(null);
                  }}
                  containerStyle={styles.halfInput}
                />
              </View>

              {isEventForm ? (
                <View style={styles.eventHotelBox}>
                  <Icon name="info" size={16} color="#047857" />
                  <Text style={styles.eventHotelText}>
                    Book only the rooms this event needs. The other rooms of {selectedHotel.name} stay available for
                    normal bookings on these dates.
                  </Text>
                </View>
              ) : null}

              <View style={styles.halfRow}>
                <Input
                  label={`Number of Rooms * (max ${hotelRoomCount})`}
                  value={formRoomIds ? String(formRoomIds.length) : totalRoomsCount}
                  onChangeText={(t) => {
                    setTotalRoomsCount(t);
                    setFormRoomIds(null);
                  }}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
                <Input
                  label="Number of Guests *"
                  value={adults}
                  onChangeText={setAdults}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
              </View>

              {/* Which rooms to book */}
              <Text style={styles.formSectionLabel}>Rooms to Book *</Text>
              <View style={styles.roomsBox}>
                {formRoomIds && formRoomIds.length ? (
                  <Text style={styles.roomsBoxText}>
                    {formRoomIds.length} chosen:{' '}
                    {roomList(
                      rooms
                        .filter((r) => formRoomIds.includes(r.id))
                        .map((r) => r.roomNumber)
                    )}
                  </Text>
                ) : (
                  <Text style={styles.roomsBoxText}>
                    Auto: the first free rooms for these dates are booked. Or choose the rooms yourself.
                  </Text>
                )}
                <View style={styles.roomsBoxActions}>
                  <TouchableOpacity style={styles.allocateBtn} onPress={() => setShowFormPicker(true)}>
                    <Icon name="bed" size={14} color="#7C3AED" />
                    <Text style={styles.allocateBtnText}>{formRoomIds ? 'Change Rooms' : 'Choose Rooms Myself'}</Text>
                  </TouchableOpacity>
                  {formRoomIds ? (
                    <TouchableOpacity style={styles.cancelBtn} onPress={() => setFormRoomIds(null)}>
                      <Text style={styles.cancelBtnText}>Use Auto</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>

              {/* Amounts: exactly as typed (GST included) */}
              <View style={styles.halfRow}>
                <Input
                  label={isEventForm ? 'Event Amount (₹) *' : 'Total Amount (₹) *'}
                  placeholder={isEventForm ? 'e.g. 250000' : 'Total for the stay'}
                  value={totalAmount}
                  onChangeText={setTotalAmount}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
                <Input
                  label="Advance Paid (₹)"
                  placeholder="0"
                  value={advanceAmount}
                  onChangeText={setAdvanceAmount}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
              </View>
              <Text style={styles.formHint}>
                Enter the final amount agreed. GST ({GST_PERCENT_LABEL}) is included in it; nothing is added.
              </Text>
              {formMoney.tooMuch ? (
                <Text style={styles.formError}>The advance cannot be more than the total amount.</Text>
              ) : formMoney.status && formMoney.total !== null ? (
                <View style={styles.payStatusRow}>
                  <Badge
                    label={formMoney.status.toUpperCase()}
                    variant={formMoney.status === 'paid' ? 'success' : formMoney.status === 'partial' ? 'warning' : 'error'}
                    size="sm"
                  />
                  <Text style={styles.formHintInline}>
                    {formMoney.status === 'paid' ? 'Fully paid' : `Balance due: ${formatCurrency(formMoney.balance)}`}
                  </Text>
                </View>
              ) : null}

              {/* Payment Method */}
              <Text style={styles.formSectionLabel}>Advance Payment Mode</Text>
              <View style={styles.payModeRow}>
                {(['UPI', 'Cash', 'Card'] as const).map((m) => (
                  <TouchableOpacity
                    key={m}
                    style={[styles.payModeBtn, paymentMethod === m && styles.payModeBtnActive]}
                    onPress={() => setPaymentMethod(m)}
                  >
                    <Text style={[styles.payModeText, paymentMethod === m && styles.payModeTextActive]}>
                      {m}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Input
                label="Special Requests / Notes"
                placeholder="e.g. Ground floor preferred, vegetarian food"
                value={specialNotes}
                onChangeText={setSpecialNotes}
              />

              <Button
                title={submitting ? 'Saving...' : isEventForm ? 'Confirm Event Booking' : 'Confirm Room Booking'}
                loading={submitting}
                disabled={submitting}
                onPress={handleCreateBooking}
                variant="primary"
                size="lg"
                style={styles.modalSaveBtn}
              />
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
        <RoomPickerModal
          visible={showFormPicker}
          title="Choose rooms to book"
          subtitle={isEventForm ? eventName || 'Event' : guestName || 'Guest'}
          hotelId={selectedHotel.id}
          checkInDate={checkInDate}
          checkOutDate={checkOutDate}
          initialSelected={formRoomIds || []}
          needed={parseInt(totalRoomsCount, 10) || undefined}
          saveLabel="Use These Rooms"
          onSave={(ids) => {
            setFormRoomIds(ids);
            setTotalRoomsCount(String(ids.length));
            setShowFormPicker(false);
          }}
          onClose={() => setShowFormPicker(false)}
        />
      </Modal>

      {/* Change the rooms of an existing booking */}
      <RoomPickerModal
        visible={!!roomsTarget}
        title={roomsTarget?.eventName ? `Rooms for ${roomsTarget.eventName}` : `Rooms for ${roomsTarget?.guestName || ''}`}
        subtitle={roomsTarget?.bookingReference}
        hotelId={roomsTarget?.hotelId || selectedHotel.id}
        checkInDate={roomsTarget?.checkInDate || istToday()}
        checkOutDate={roomsTarget?.checkOutDate || addDays(istToday(), 1)}
        excludeBookingId={roomsTarget?.id}
        initialSelected={roomsTarget ? hotelService.roomsOf(roomsTarget) : []}
        needed={roomsTarget ? Math.max(hotelService.roomsOf(roomsTarget).length, roomsTarget.totalRooms || 1) : undefined}
        saving={savingRooms}
        onSave={handleSaveRooms}
        onClose={() => !savingRooms && setRoomsTarget(null)}
      />

      {/* Edit a booking (guest details, dates, amounts) */}
      <BookingEditModal booking={editTarget} onClose={() => setEditTarget(null)} />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  eventHotelBox: {
    flexDirection: 'row',
    gap: spacing.xs,
    alignItems: 'flex-start',
    backgroundColor: '#ECFDF5',
    borderColor: '#A7F3D0',
    borderWidth: 1,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  eventHotelBoxWarn: { backgroundColor: colors.warningLight, borderColor: colors.warningBorder },
  eventHotelText: { ...typography.caption, color: '#047857', flex: 1, fontWeight: '600' },
  roomListText: {
    ...typography.caption,
    color: colors.primaryNavy,
    marginLeft: 22,
    marginTop: -2,
    marginBottom: spacing.xs,
  },
  noRoomsWarn: {
    flexDirection: 'row',
    gap: spacing.xs,
    backgroundColor: colors.warningLight,
    borderRadius: borderRadius.sm,
    padding: spacing.sm,
    marginBottom: spacing.xs,
  },
  noRoomsWarnText: { ...typography.caption, color: colors.warning, flex: 1 },
  roomsBox: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    backgroundColor: colors.background,
    gap: spacing.sm,
  },
  roomsBoxText: { ...typography.caption, color: colors.textSecondary },
  roomsBoxActions: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  scrollContent: {
    padding: spacing.md,
    paddingBottom: spacing.xxl,
  },
  tabContainer: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
  },
  tabBtnActive: {
    backgroundColor: '#F1F5F9',
  },
  tabText: {
    ...typography.subtitle2,
    color: colors.textSecondary,
    marginLeft: 6,
    fontWeight: '600',
  },
  tabTextActive: {
    color: colors.primaryNavy,
    fontWeight: '800',
  },
  tabTextActiveEvent: {
    color: '#7C3AED',
    fontWeight: '800',
  },
  searchBar: {
    marginBottom: spacing.sm,
  },
  eventNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F5F3FF',
    borderWidth: 1,
    borderColor: '#DDD6FE',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  eventNoticeText: {
    ...typography.captionMedium,
    color: '#6D28D9',
    marginLeft: spacing.sm,
    flex: 1,
    lineHeight: 18,
  },
  sectionHeader: {
    ...typography.h3,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
    paddingHorizontal: 2,
  },
  bookingCard: {
    marginBottom: spacing.md,
    borderRadius: borderRadius.lg,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: spacing.sm,
  },
  identityBlock: {
    flex: 1,
  },
  eventName: {
    ...typography.subtitle1,
    color: '#7C3AED',
    fontWeight: '800',
  },
  guestName: {
    ...typography.subtitle1,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  customerSub: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 1,
  },
  allocationBox: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  allocCol: {
    alignItems: 'center',
    flex: 1,
  },
  allocNum: {
    ...typography.h2,
    color: colors.textPrimary,
    fontWeight: '800',
  },
  allocLabel: {
    ...typography.caption,
    color: colors.textMuted,
    fontSize: 10,
    marginTop: 2,
  },
  allocDivider: {
    width: 1,
    height: 32,
    backgroundColor: '#E2E8F0',
  },
  stayDetails: {
    marginBottom: spacing.sm,
  },
  stayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 2,
  },
  stayText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
    marginLeft: 6,
  },
  financeBox: {
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: spacing.xs,
    marginBottom: spacing.sm,
  },
  financeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 3,
  },
  financeLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  financeVal: {
    ...typography.captionMedium,
    color: colors.textPrimary,
  },
  actionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: spacing.sm,
  },
  allocateBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F5F3FF',
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: borderRadius.md,
  },
  allocateBtnText: {
    ...typography.captionMedium,
    color: '#7C3AED',
    marginLeft: 4,
    fontWeight: '700',
  },
  cancelBtn: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: borderRadius.md,
    backgroundColor: '#FEF2F2',
  },
  cancelBtnText: {
    ...typography.captionMedium,
    color: colors.error,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xxl,
  },
  emptyTitle: {
    ...typography.subtitle1,
    color: colors.textPrimary,
    fontWeight: '700',
    marginTop: spacing.md,
  },
  emptyDesc: {
    ...typography.caption,
    color: colors.textMuted,
    marginTop: 4,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.xl,
    padding: spacing.lg,
    maxHeight: '92%',
    ...shadows.lg,
  },
  smallModal: {
    maxHeight: 340,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    paddingBottom: spacing.sm,
  },
  modalTitle: {
    ...typography.h3,
    color: colors.textPrimary,
  },
  eventSubTitle: {
    ...typography.captionMedium,
    color: '#7C3AED',
    marginTop: 2,
  },
  allocDetailsRow: {
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginTop: spacing.sm,
  },
  allocDetailLabel: {
    ...typography.caption,
    color: colors.textSecondary,
    marginBottom: 2,
  },
  halfRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  halfInput: {
    flex: 1,
  },
  formSectionLabel: {
    ...typography.subtitle2,
    color: colors.textPrimary,
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
  },
  roomTypeScroll: {
    flexDirection: 'row',
    marginBottom: spacing.md,
  },
  typePill: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.full,
    backgroundColor: '#F1F5F9',
    marginRight: spacing.xs,
  },
  typePillActive: {
    backgroundColor: colors.primaryNavy,
  },
  typePillText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
  },
  typePillTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  payModeRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  payModeBtn: {
    flex: 1,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.md,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
  },
  payModeBtnActive: {
    backgroundColor: '#059669',
  },
  payModeText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
  },
  payModeTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  modalSaveBtn: {
    marginTop: spacing.md,
    marginBottom: spacing.md,
  },
  modalActionsRow: {
    flexDirection: 'row',
    marginTop: spacing.sm,
  },
  badgeCol: { alignItems: 'flex-end' },
  editBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primaryTint,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: borderRadius.md,
  },
  editBtnText: { ...typography.captionMedium, color: colors.primaryNavy, fontWeight: '700' },
  formHint: { ...typography.caption, color: colors.textSecondary, marginTop: -spacing.xs, marginBottom: spacing.sm },
  formHintInline: { ...typography.caption, color: colors.textSecondary, flexShrink: 1 },
  formError: { ...typography.caption, color: colors.error, fontWeight: '600', marginBottom: spacing.sm },
  payStatusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md, flexWrap: 'wrap' },
});

export default AdvanceBookingScreen;
