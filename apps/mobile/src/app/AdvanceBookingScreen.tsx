/**
 * ResortOS - Advance Booking & Event Room Allocation Module
 * Unified reservations console supporting Normal Room Bookings and
 * Event Room Bookings (Required vs Allocated vs Remaining room tracking).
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
import { apiClient } from '../services/apiClient';
import { istToday, addDays } from '../components/common/MiniCalendarModal';
import { RoomPickerModal } from '../components/common/RoomPickerModal';
import { Booking } from '../types/hotel';

export const AdvanceBookingScreen: React.FC = () => {
  const { goBack } = useNavigation();
  const {
    bookings,
    rooms,
    selectedHotel,
    createBooking,
    cancelBooking,
    refresh,
  } = useHotel();

  const hotelCheckIn = formatClock(selectedHotel.checkInTime, '12:00 PM');
  const hotelCheckOut = formatClock(selectedHotel.checkOutTime, '11:00 AM');
  const hotelRoomCount = rooms.filter((r) => r.hotelId === selectedHotel.id).length || selectedHotel.totalRooms || 0;
  const nightsBetween = (a: string, b: string) => {
    const n = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
    return Number.isFinite(n) ? n : 0;
  };

  // Mode: 'normal' vs 'event'
  const [activeTab, setActiveTab] = useState<'normal' | 'event'>('normal');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);

  // Form states
  const [bookingType, setBookingType] = useState<'normal' | 'event'>('normal');
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('+91 ');
  const [guestEmail, setGuestEmail] = useState('');
  const [guestAddress, setGuestAddress] = useState('');
  const [checkInDate, setCheckInDate] = useState(istToday());
  const [checkOutDate, setCheckOutDate] = useState(addDays(istToday(), 1));
  const [adults, setAdults] = useState('2');
  const [children, setChildren] = useState('0');
  const [totalRoomsCount, setTotalRoomsCount] = useState('1');
  const [roomPrice, setRoomPrice] = useState('2500');
  const [advanceAmount, setAdvanceAmount] = useState('2500');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'UPI' | 'Card'>('UPI');
  const [specialNotes, setSpecialNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Event specific fields: an event books the whole hotel for one lump-sum amount
  const [eventName, setEventName] = useState('');
  const [eventAmount, setEventAmount] = useState('');
  const [blockingId, setBlockingId] = useState<string | null>(null);

  // Additional Allocation Modal
  // Rooms for a new booking: null = the server auto-picks free rooms (preferring the room type).
  const [formRoomIds, setFormRoomIds] = useState<string[] | null>(null);
  const [showFormPicker, setShowFormPicker] = useState(false);
  // Change / add rooms of an existing booking
  const [roomsTarget, setRoomsTarget] = useState<Booking | null>(null);
  const [savingRooms, setSavingRooms] = useState(false);

  // Filter bookings
  const filteredBookings = useMemo(() => {
    return bookings.filter((b) => {
      const isEvent = b.bookingType === 'event' || Boolean(b.eventName);
      if (activeTab === 'normal' && isEvent) return false;
      if (activeTab === 'event' && !isEvent) return false;

      const matchesSearch =
        b.guestName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        b.bookingReference.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (b.eventName && b.eventName.toLowerCase().includes(searchQuery.toLowerCase()));

      return matchesSearch;
    });
  }, [bookings, activeTab, searchQuery]);

  const openAddModal = (type: 'normal' | 'event') => {
    setBookingType(type);
    setGuestName('');
    setGuestPhone('+91 ');
    setGuestEmail('');
    setGuestAddress('');
    setCheckInDate(istToday());
    setCheckOutDate(addDays(istToday(), 1));
    setAdults('2');
    setChildren('0');
    setTotalRoomsCount('1');
    setRoomPrice('2500');
    setAdvanceAmount('0');
    setPaymentMethod('UPI');
    setSpecialNotes('');
    setEventName('');
    setEventAmount('');
    setFormRoomIds(null);
    setShowAddModal(true);
  };

  const handleCreateBooking = async () => {
    if (submitting) return;

    if (!guestName.trim()) {
      Alert.alert('Required Field', 'Please enter guest / customer name');
      return;
    }
    if (bookingType === 'event' && !eventName.trim()) {
      Alert.alert('Required Field', 'Please enter event name');
      return;
    }

    const price = parseFloat(roomPrice) || 2500;
    const count = parseInt(totalRoomsCount, 10) || 0;
    const advance = parseFloat(advanceAmount) || 0;
    const nights = nightsBetween(checkInDate, checkOutDate);
    const chosenRooms = formRoomIds && formRoomIds.length ? formRoomIds : null;
    const roomsBooked = chosenRooms ? chosenRooms.length : count;
    const guests = (parseInt(adults, 10) || 1) + (parseInt(children, 10) || 0);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(checkInDate) || !/^\d{4}-\d{2}-\d{2}$/.test(checkOutDate) || nights < 1) {
      Alert.alert('Check Dates', 'Enter dates as YYYY-MM-DD, with check-out at least one day after check-in.');
      return;
    }

    // Event: one lump-sum amount; the server books the whole hotel and refuses overlapping dates.
    if (bookingType === 'event') {
      const amount = parseFloat(eventAmount) || 0;
      if (amount <= 0) {
        Alert.alert('Required Field', 'Enter the event amount.');
        return;
      }
      if (advance > amount) {
        Alert.alert('Check Amounts', 'The advance cannot be more than the event amount.');
        return;
      }
      setSubmitting(true);
      try {
        const created = await createBooking({
          hotelId: selectedHotel.id,
          bookingType: 'event',
          eventName: eventName.trim(),
          guestName,
          guestPhone,
          guestEmail,
          checkInDate,
          checkOutDate,
          nightsCount: nights,
          numberOfGuests: guests,
          status: 'confirmed',
          totalAmount: amount,
          depositPaid: advance,
          advanceAmount: advance,
          paymentStatus: advance >= amount ? 'paid' : advance > 0 ? 'partial' : 'unpaid',
          paymentMethod,
          specialRequests: specialNotes,
          roomPrice: 0,
        } as any);
        setShowAddModal(false);
        const n = created?.roomNumbers?.length || hotelRoomCount;
        Alert.alert(
          'Event Booked',
          `${eventName.trim()}: the whole hotel (${n} rooms) is booked from ${checkInDate} to ${checkOutDate}.\n\nThese dates now show as sold out.`
        );
      } catch (err: any) {
        Alert.alert('Event Not Booked', err?.message || 'Could not book the event.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (roomsBooked < 1) {
      Alert.alert('Required Field', 'Enter the number of rooms.');
      return;
    }
    if (hotelRoomCount > 0 && roomsBooked > hotelRoomCount) {
      Alert.alert('Too Many Rooms', `${selectedHotel.name} has ${hotelRoomCount} rooms. You entered ${roomsBooked}.`);
      return;
    }

    setSubmitting(true);
    try {
      const created = await createBooking({
        ...(chosenRooms ? { roomIds: chosenRooms } : { autoAssignRooms: roomsBooked }),
        hotelId: selectedHotel.id,
        guestName,
        guestPhone,
        guestEmail,
        roomCategory: 'Room' as any,
        checkInDate,
        checkOutDate,
        nightsCount: nights,
        numberOfGuests: guests,
        totalRooms: roomsBooked,
        status: 'confirmed',
        totalAmount: price * roomsBooked * nights,
        depositPaid: advance,
        paymentStatus: advance > 0 ? 'partial' : 'unpaid',
        paymentMethod,
        specialRequests: specialNotes,
        bookingType,
        roomPrice: price,
        advanceAmount: advance,
      } as any);

      setShowAddModal(false);
      const numbers: string[] = created?.roomNumbers || [];
      Alert.alert(
        'Booking Saved',
        `${roomsBooked} ${roomsBooked === 1 ? 'room' : 'rooms'} blocked for ${nights} ${nights === 1 ? 'night' : 'nights'}` +
          (numbers.length ? `:\n${numbers.join(', ')}` : '.') +
          '\n\nThese rooms are no longer offered to walk-ins for these dates.'
      );
    } catch (err: any) {
      console.error('Failed to create booking:', err);
      Alert.alert(
        'Database Error',
        err?.message || 'Failed to persist booking to TiDB Cloud. Please check your connection and retry.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openRoomsPicker = (booking: Booking) => setRoomsTarget(booking);

  // Older events held only some rooms: take the whole hotel (refused if other bookings overlap).
  const handleBlockWholeHotel = (b: Booking) => {
    Alert.alert('Book Whole Hotel', `Book all ${hotelRoomCount} rooms for ${b.eventName || b.guestName} (${b.checkInDate} to ${b.checkOutDate})?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Book Whole Hotel',
        onPress: async () => {
          setBlockingId(b.id);
          try {
            const r = await apiClient.blockWholeHotel(b.id);
            await refresh();
            Alert.alert('Done', `${r.allocatedRooms} rooms are now booked for this event. These dates show as sold out.`);
          } catch (e: any) {
            Alert.alert('Not Possible', e?.message || 'Could not book the whole hotel.');
          } finally {
            setBlockingId(null);
          }
        },
      },
    ]);
  };

  const handleSaveRooms = async (roomIds: string[]) => {
    if (!roomsTarget) return;
    setSavingRooms(true);
    try {
      const r = await apiClient.setBookingRooms(roomsTarget.id, roomIds);
      const who = roomsTarget.eventName || roomsTarget.guestName;
      setRoomsTarget(null);
      await refresh();
      Alert.alert(
        'Rooms Saved',
        `${r.roomNumbers.length} ${r.roomNumbers.length === 1 ? 'room' : 'rooms'} blocked for ${who}:\n${r.roomNumbers.join(', ')}` +
          (r.remainingRooms > 0 ? `\n\n${r.remainingRooms} more rooms still needed.` : '')
      );
    } catch (e: any) {
      Alert.alert('Not Saved', e?.message || 'Could not save the rooms.');
    } finally {
      setSavingRooms(false);
    }
  };

  /** '101, 102, 103 … +17 more' */
  const roomList = (nums: string[], max = 12) =>
    nums.length <= max ? nums.join(', ') : `${nums.slice(0, max).join(', ')} … +${nums.length - max} more`;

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
          onPress={() => setActiveTab('normal')}
        >
          <Icon name="calendar" size={16} color={activeTab === 'normal' ? colors.primaryNavy : colors.textSecondary} />
          <Text style={[styles.tabText, activeTab === 'normal' && styles.tabTextActive]}>
            Room Bookings
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'event' && styles.tabBtnActive]}
          onPress={() => setActiveTab('event')}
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
              ? 'Search guest name or reference...'
              : 'Search event name, customer or contact...'
          }
          value={searchQuery}
          onChangeText={setSearchQuery}
          leftIcon="calendar"
          containerStyle={styles.searchBar}
        />

        {/* Tab Notice */}
        {activeTab === 'event' && (
          <View style={styles.eventNotice}>
            <Icon name="info" size={16} color="#7C3AED" />
            <Text style={styles.eventNoticeText}>
              Event Room Allocation tracks Required Rooms vs Allocated Rooms vs Remaining Rooms for large groups.
            </Text>
          </View>
        )}

        {/* Bookings List */}
        <Text style={styles.sectionHeader}>
          {activeTab === 'normal'
            ? `Individual Guest Bookings (${filteredBookings.length})`
            : `Event Group Allocations (${filteredBookings.length})`}
        </Text>

        {filteredBookings.map((b) => {
          const isEvent = b.bookingType === 'event' || Boolean(b.eventName);
          const roomsCount = b.totalRooms || b.allocatedRooms || 1;
          const isActive = b.status === 'confirmed' || b.status === 'pending' || b.status === 'checked_in';
          const hasRooms = !!(b.roomIds && b.roomIds.length);
          const wholeHotel = isEvent && hotelRoomCount > 0 && (b.roomIds?.length || 0) >= hotelRoomCount;

          return (
            <Card key={b.id} padding="lg" variant="elevated" style={styles.bookingCard}>
              <View style={styles.cardHeader}>
                <View style={styles.identityBlock}>
                  {isEvent ? (
                    <>
                      <Text style={styles.eventName}>{b.eventName || 'Event Group Booking'}</Text>
                      <Text style={styles.customerSub}>
                        Host: {b.guestName} • {b.guestPhone}
                      </Text>
                    </>
                  ) : (
                    <>
                      <Text style={styles.guestName}>{b.guestName}</Text>
                      <Text style={styles.customerSub}>{b.bookingReference}</Text>
                    </>
                  )}
                </View>

                <Badge
                  label={b.status.toUpperCase()}
                  variant={b.status === 'confirmed' ? 'primary' : 'success'}
                  size="sm"
                />
              </View>

              {/* EVENT: the whole hotel is booked for its dates */}
              {isEvent && isActive && (
                <View style={[styles.eventHotelBox, !wholeHotel && styles.eventHotelBoxWarn]}>
                  <Icon
                    name={wholeHotel ? 'check-circle' : 'alert-triangle'}
                    size={16}
                    color={wholeHotel ? '#047857' : colors.warning}
                  />
                  <Text style={[styles.eventHotelText, !wholeHotel && { color: colors.warning }]}>
                    {wholeHotel
                      ? `Whole hotel booked (${b.roomIds?.length || b.totalRooms || hotelRoomCount} rooms). Sold out for these dates.`
                      : `Only ${b.roomIds?.length || 0} of ${hotelRoomCount} rooms are held for this event. Tap "Book Whole Hotel".`}
                  </Text>
                </View>
              )}

              {/* Date & Stay Details */}
              <View style={styles.stayDetails}>
                <View style={styles.stayRow}>
                  <Icon name="clock" size={14} color={colors.textSecondary} />
                  <Text style={styles.stayText}>
                    {formatDate(b.checkInDate)}, {hotelCheckIn} → {formatDate(b.checkOutDate)}, {hotelCheckOut} ({b.nightsCount} {b.nightsCount === 1 ? 'Night' : 'Nights'})
                  </Text>
                </View>
                {!isEvent ? (
                  <View style={styles.stayRow}>
                    <Icon name="bed" size={14} color={colors.primaryNavy} />
                    <Text style={[styles.stayText, { fontWeight: '700', color: colors.primaryNavy }]}>
                      {roomsCount} {roomsCount === 1 ? 'Room' : 'Rooms'} Booked
                    </Text>
                  </View>
                ) : null}
                {isEvent ? null : b.roomNumbers && b.roomNumbers.length ? (
                  <Text style={styles.roomListText}>Rooms: {roomList(b.roomNumbers)}</Text>
                ) : b.status === 'confirmed' || b.status === 'pending' ? (
                  <View style={styles.noRoomsWarn}>
                    <Icon name="alert-triangle" size={14} color={colors.warning} />
                    <Text style={styles.noRoomsWarnText}>
                      No rooms blocked yet, so these rooms can still be given to walk-ins. Tap "Choose Rooms".
                    </Text>
                  </View>
                ) : null}
                <View style={styles.stayRow}>
                  <Icon name="user" size={14} color={colors.textSecondary} />
                  <Text style={styles.stayText}>
                    {b.numberOfGuests || 2} Total Guests
                  </Text>
                </View>
              </View>

              {/* Financial Breakdown */}
              <View style={styles.financeBox}>
                <View style={styles.financeRow}>
                  <Text style={styles.financeLabel}>{isEvent ? 'Event Amount:' : 'Total Booking Amount:'}</Text>
                  <Text style={styles.financeVal}>{formatCurrency(b.totalAmount)}</Text>
                </View>
                <View style={styles.financeRow}>
                  <Text style={styles.financeLabel}>Advance Paid:</Text>
                  <Text style={[styles.financeVal, { color: '#047857' }]}>
                    {formatCurrency(b.depositPaid)}
                  </Text>
                </View>
                <View style={styles.financeRow}>
                  <Text style={styles.financeLabel}>Remaining Balance Due:</Text>
                  <Text style={[styles.financeVal, { color: '#DC2626', fontWeight: '800' }]}>
                    {formatCurrency(Math.max(0, b.totalAmount - b.depositPaid))}
                  </Text>
                </View>
              </View>

              {/* Action Buttons */}
              <View style={styles.actionsRow}>
                {isEvent && isActive && !wholeHotel && (
                  <TouchableOpacity
                    style={styles.allocateBtn}
                    onPress={() => handleBlockWholeHotel(b)}
                    disabled={blockingId === b.id}
                  >
                    <Icon name="hotel" size={14} color="#7C3AED" />
                    <Text style={styles.allocateBtnText}>{blockingId === b.id ? 'Booking…' : 'Book Whole Hotel'}</Text>
                  </TouchableOpacity>
                )}
                {!isEvent && isActive && (
                  <TouchableOpacity style={styles.allocateBtn} onPress={() => openRoomsPicker(b)}>
                    <Icon name="bed" size={14} color="#7C3AED" />
                    <Text style={styles.allocateBtnText}>{hasRooms ? 'Change Rooms' : 'Choose Rooms'}</Text>
                  </TouchableOpacity>
                )}

                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={() => {
                    Alert.alert('Cancel Booking', `Cancel reservation for ${b.guestName}?`, [
                      { text: 'No', style: 'cancel' },
                      {
                        text: 'Cancel Reservation',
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
            <Text style={styles.emptyTitle}>No Reservations Found</Text>
            <Text style={styles.emptyDesc}>No active bookings matching your criteria.</Text>
          </View>
        )}
      </ScrollView>

      {/* Add Booking Modal (Normal or Event) */}
      <Modal visible={showAddModal} animationType="slide" transparent>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {bookingType === 'normal' ? 'New Room Reservation' : 'New Event Booking'}
              </Text>
              <TouchableOpacity
                onPress={() => !submitting && setShowAddModal(false)}
                disabled={submitting}
              >
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              {bookingType === 'event' && (
                <Input
                  label="Event Name *"
                  placeholder="e.g. Singhania Wedding Reception"
                  value={eventName}
                  onChangeText={setEventName}
                />
              )}

              <Input
                label={bookingType === 'event' ? 'Primary Customer / Host Name *' : 'Guest Full Name *'}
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
                  onChangeText={setCheckInDate}
                  containerStyle={styles.halfInput}
                />
                <Input
                  label={`Check-out (${hotelCheckOut})`}
                  placeholder="YYYY-MM-DD"
                  value={checkOutDate}
                  onChangeText={setCheckOutDate}
                  containerStyle={styles.halfInput}
                />
              </View>

              {bookingType === 'event' ? (
                <>
                  <View style={styles.eventHotelBox}>
                    <Icon name="hotel" size={16} color="#047857" />
                    <Text style={styles.eventHotelText}>
                      An event books the whole hotel ({hotelRoomCount} rooms) for these dates. It can't overlap other
                      bookings, and these dates will show as sold out.
                    </Text>
                  </View>
                  <View style={styles.halfRow}>
                    <Input
                      label="Event Amount (₹) *"
                      placeholder="e.g. 250000"
                      value={eventAmount}
                      onChangeText={setEventAmount}
                      keyboardType="numeric"
                      containerStyle={styles.halfInput}
                    />
                    <Input
                      label="Advance Amount (₹)"
                      value={advanceAmount}
                      onChangeText={setAdvanceAmount}
                      keyboardType="numeric"
                      containerStyle={styles.halfInput}
                    />
                  </View>
                  <Input
                    label="Number of Guests"
                    value={adults}
                    onChangeText={setAdults}
                    keyboardType="numeric"
                  />
                </>
              ) : (
                <>
                  <View style={styles.halfRow}>
                    <Input
                      label={`Number of Rooms * (max ${hotelRoomCount})`}
                      value={totalRoomsCount}
                      onChangeText={setTotalRoomsCount}
                      keyboardType="numeric"
                      containerStyle={styles.halfInput}
                    />
                    <Input
                      label="Number of Guests"
                      value={adults}
                      onChangeText={setAdults}
                      keyboardType="numeric"
                      containerStyle={styles.halfInput}
                    />
                  </View>

                  {/* Which rooms to block */}
                  <Text style={styles.formSectionLabel}>Rooms to Block *</Text>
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
                        Auto: the first free rooms for these dates. They are blocked for this booking.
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

                  <View style={styles.halfRow}>
                    <Input
                      label="Room Rate / Night (₹)"
                      value={roomPrice}
                      onChangeText={setRoomPrice}
                      keyboardType="numeric"
                      containerStyle={styles.halfInput}
                    />
                    <Input
                      label="Advance Amount (₹)"
                      value={advanceAmount}
                      onChangeText={setAdvanceAmount}
                      keyboardType="numeric"
                      containerStyle={styles.halfInput}
                    />
                  </View>
                </>
              )}

              {/* Payment Method */}
              <Text style={styles.formSectionLabel}>Advance Payment Mode *</Text>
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
                title={
                  submitting
                    ? 'Saving to Database...'
                    : bookingType === 'event'
                    ? 'Confirm Event Booking (Whole Hotel)'
                    : 'Confirm Room Booking'
                }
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
          title="Choose rooms to block"
          subtitle={bookingType === 'event' ? eventName || 'Event' : guestName || 'Guest'}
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

      {/* Change / add rooms of an existing booking */}
      <RoomPickerModal
        visible={!!roomsTarget}
        title={roomsTarget?.eventName ? `Rooms for ${roomsTarget.eventName}` : `Rooms for ${roomsTarget?.guestName || ''}`}
        subtitle={roomsTarget?.bookingReference}
        hotelId={roomsTarget?.hotelId || selectedHotel.id}
        checkInDate={roomsTarget?.checkInDate || istToday()}
        checkOutDate={roomsTarget?.checkOutDate || addDays(istToday(), 1)}
        excludeBookingId={roomsTarget?.id}
        initialSelected={roomsTarget?.roomIds || []}
        needed={roomsTarget ? roomsTarget.totalRooms || roomsTarget.allocatedRooms || 1 : undefined}
        saving={savingRooms}
        onSave={handleSaveRooms}
        onClose={() => setRoomsTarget(null)}
      />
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
});

export default AdvanceBookingScreen;
