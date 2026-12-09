/**
 * ResortOS - Check-In, Check-Out & Room Operations
 * Fast walk-in check-in with dynamic date-based room selection,
 * detailed check-out billing settlement, room reassignment,
 * and the room board (a room is available unless a booking covers that day).
 */

import React, { useState, useMemo, useEffect } from 'react';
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
  Linking,
  useWindowDimensions,
  Keyboard,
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
import { formatCurrency, floorLabel, formatClock, bookingRoomsLabel } from '../utils/formatters';
import { Room, Booking, IdProofType } from '../types/hotel';
import { apiClient } from '../services/apiClient';
import { hotelService } from '../services/hotelService';
import { ExportGuestsModal } from '../components/documents/ExportGuestsModal';
import { DocumentsModal } from '../components/documents/DocumentsModal';
import { AttachButtons, AttachmentList, useAttachments } from '../components/documents/Attachments';
import { GST_RATE, GST_LABEL, GST_SPLIT_LABEL, GST_PERCENT_LABEL } from '../config/tax';

interface ExtraChargeItem {
  id: string;
  name: string;
  amount: number;
}

export const CheckInRoomsScreen: React.FC = () => {
  const { goBack, params, currentScreen } = useNavigation();
  const {
    todayArrivals,
    rooms,
    bookings,
    availableRooms,
    checkInGuest,
    checkOutGuest,
    updateRoomStatus,
    selectedHotel,
    createBooking,
    isRoomAvailable,
    reassignRoom,
    currentUser,
    hotels,
    allRooms,
    allBookings,
    todayStr,
    switchHotel,
    refresh,
  } = useHotel();

  // Opened as Room Management -> only the room grid. Opened as Check-In & Check-Out -> two tabs:
  // Check-In (arrivals + guests in house) and Check-Out (guests who have checked out).
  const isRoomsView = currentScreen === 'rooms' || params?.initialTab === 'inventory';
  const [activeTab, setActiveTab] = useState<'arrivals' | 'checkouts' | 'inventory'>(
    isRoomsView ? 'inventory' : params?.initialTab === 'checkouts' ? 'checkouts' : 'arrivals'
  );
  // Admins can see one hotel or every hotel together ("All Hotels" on the dashboard). Guest buttons
  // and walk-ins always work inside one hotel: they switch to that hotel first.
  const canPickHotel = currentUser?.role === 'ADMIN' && hotels.length > 1;
  const [viewAll, setViewAll] = useState<boolean>(canPickHotel && params?.hotelId === 'all');
  const [pendingWalkInHotel, setPendingWalkInHotel] = useState<string | null>(null);
  const [pendingGuestAction, setPendingGuestAction] = useState<{
    bookingId: string;
    hotelId: string;
    kind: 'checkin' | 'checkout' | 'reassign';
  } | null>(null);
  const hotelNameOf = (id: string) => hotels.find((h) => h.id === id)?.name || '';
  const [searchQuery, setSearchQuery] = useState('');
  const [roomStatusFilter, setRoomStatusFilter] = useState<string>('ALL');

  // Today comes from the app (India date, moves on at midnight); tomorrow is the default check-out.
  const tomorrowStr = useMemo(
    () => new Date(Date.parse(`${todayStr}T00:00:00Z`) + 86400000).toISOString().slice(0, 10),
    [todayStr]
  );

  // --- Walk-in Check-in Modal State (12 fields required) ---
  const [showWalkInModal, setShowWalkInModal] = useState(false);
  // Booking whose ID documents are being viewed/uploaded
  const [docsBooking, setDocsBooking] = useState<Booking | null>(null);
  const [walkInGuestName, setWalkInGuestName] = useState('');
  const [walkInPhone, setWalkInPhone] = useState('+91 ');
  const [walkInGuestsCount, setWalkInGuestsCount] = useState('2');
  const [walkInCheckInDate, setWalkInCheckInDate] = useState(todayStr);
  const [walkInCheckOutDate, setWalkInCheckOutDate] = useState(tomorrowStr);
  const [walkInRoomIds, setWalkInRoomIds] = useState<string[]>([]);
  const [walkInRoomsCount, setWalkInRoomsCount] = useState('1');
  const [walkInAdvance, setWalkInAdvance] = useState('2500');
  const [walkInTotalAmount, setWalkInTotalAmount] = useState('2500');
  const [walkInPaymentStatus, setWalkInPaymentStatus] = useState<'paid' | 'partial' | 'unpaid'>('paid');
  const [walkInNotes, setWalkInNotes] = useState('');
  const [walkInAddress, setWalkInAddress] = useState('');
  const [walkInIdType, setWalkInIdType] = useState('Aadhaar Card');
  const [walkInIdNumber, setWalkInIdNumber] = useState('');
  const [walkInDocType, setWalkInDocType] = useState<'id_front' | 'id_back'>('id_front');
  const [walkInSubmitting, setWalkInSubmitting] = useState(false);
  // Walk-in popup sizing. On Android (old architecture, used by the APK) a transparent Modal is
  // first laid out at a size taller than the visible screen, so a card sized in % of it ran off
  // the bottom and its last part could not be scrolled into view until something re-rendered.
  // Size the card from the real window height instead, anchor it to the top, and re-lay out the
  // form once the popup has finished opening.
  const { height: windowHeight } = useWindowDimensions();
  const walkInTopGap = Math.max(16, Math.round(windowHeight * 0.05));
  // Keep the card above the on-screen keyboard (its height no longer follows the popup layer).
  const [walkInKeyboard, setWalkInKeyboard] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => setWalkInKeyboard(e.endCoordinates?.height || 0));
    const hide = Keyboard.addListener('keyboardDidHide', () => setWalkInKeyboard(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  const walkInCardHeight = Math.round(
    walkInKeyboard > 0
      ? Math.max(260, Math.min(windowHeight * 0.84, windowHeight - walkInKeyboard - walkInTopGap - 16))
      : windowHeight * 0.84
  );
  const [walkInLayoutKey, setWalkInLayoutKey] = useState(0);
  const [walkInRelayout, setWalkInRelayout] = useState(0);
  const walkInDocs = useAttachments();

  // --- Room Reassignment & Pending Check-in Modal ---
  const [showReassignModal, setShowReassignModal] = useState(false);
  const [selectedBookingForReassign, setSelectedBookingForReassign] = useState<Booking | null>(null);
  const [reassignRoomId, setReassignRoomId] = useState('');
  const [isCheckInAction, setIsCheckInAction] = useState(false);

  // --- Check-out Folio Settlement Modal ---
  const [showCheckOutModal, setShowCheckOutModal] = useState(false);
  const [activeCheckOutBooking, setActiveCheckOutBooking] = useState<Booking | null>(null);
  const [activeCheckOutRoom, setActiveCheckOutRoom] = useState<Room | null>(null);
  const [extraItems, setExtraItems] = useState<ExtraChargeItem[]>([]);
  const [newExtraName, setNewExtraName] = useState('');
  const [newExtraAmount, setNewExtraAmount] = useState('');
  const [discountAmount, setDiscountAmount] = useState('0');
  const [paymentMode, setPaymentMode] = useState<'Cash' | 'UPI' | 'Card'>('UPI');

  // Hotel check-in / check-out times from Hotel Management settings (default 12 PM / 11 AM)
  const hotelCheckIn = formatClock(selectedHotel.checkInTime, '12:00 PM');
  const hotelCheckOut = formatClock(selectedHotel.checkOutTime, '11:00 AM');

  // Filtered rooms for active hotel
  const hotelRooms = useMemo(() => {
    return rooms.filter((r) => r.hotelId === selectedHotel.id);
  }, [rooms, selectedHotel.id]);

  // What the board and the guest lists show: the hotel in use, or every hotel for "All Hotels".
  const boardRooms = useMemo(() => (viewAll ? allRooms : hotelRooms), [viewAll, allRooms, hotelRooms]);
  const scopeBookings = useMemo(
    () => (viewAll ? allBookings : bookings.filter((b) => b.hotelId === selectedHotel.id)),
    [viewAll, allBookings, bookings, selectedHotel.id]
  );

  // Room board: every room is simply available or not today, from bookings and dates only
  // (no cleaning / maintenance). A room is free again on its guest's check-out date.
  const roomStates = useMemo(
    () => hotelService.getRoomStates(boardRooms, scopeBookings, todayStr),
    [boardRooms, scopeBookings, todayStr]
  );
  const roomFloors = useMemo(() => {
    const hotelOrder = (id: string) => {
      const i = hotels.findIndex((h) => h.id === id);
      return i < 0 ? 99 : i;
    };
    const sorted = [...boardRooms].sort(
      (a, b) =>
        hotelOrder(a.hotelId) - hotelOrder(b.hotelId) ||
        (a.floor ?? 1) - (b.floor ?? 1) ||
        (parseInt(a.roomNumber, 10) || 0) - (parseInt(b.roomNumber, 10) || 0) ||
        a.roomNumber.localeCompare(b.roomNumber)
    );
    const groups: { key: string; hotelId: string; floor: number; rooms: Room[]; firstOfHotel: boolean }[] = [];
    sorted.forEach((r) => {
      const f = r.floor ?? 1;
      const g = groups.find((x) => x.hotelId === r.hotelId && x.floor === f);
      if (g) g.rooms.push(r);
      else
        groups.push({
          key: `${r.hotelId}:${f}`,
          hotelId: r.hotelId,
          floor: f,
          rooms: [r],
          firstOfHotel: !groups.some((x) => x.hotelId === r.hotelId),
        });
    });
    return groups;
  }, [boardRooms, hotels]);
  const boardFree = boardRooms.length - roomStates.size;
  const bookingLabel = (b: Booking) =>
    b.bookingType === 'event' && b.eventName ? `${b.eventName} (event)` : b.guestName;
  const shortDate = (d: string) => {
    const t = Date.parse(`${d}T00:00:00Z`);
    return Number.isNaN(t) ? d : new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(t));
  };
  const showRoomInfo = (room: Room) => {
    const st = roomStates.get(room.id);
    if (!st) {
      Alert.alert(`Room ${room.roomNumber}`, `Available today.\n${viewAll ? `${hotelNameOf(room.hotelId)} • ` : ''}${floorLabel(room.floor)}`);
      return;
    }
    const b = st.booking;
    Alert.alert(
      `Room ${room.roomNumber}: not available`,
      `${st.state === 'occupied' ? 'Checked in' : 'Booked'}: ${bookingLabel(b)}${b.guestPhone ? `\n${b.guestPhone}` : ''}\n` +
        `${shortDate(b.checkInDate)} → ${shortDate(b.checkOutDate)} (available again on ${shortDate(b.checkOutDate)})`
    );
  };

  // Filtered arrivals & in-house stays for active hotel
  const filteredArrivals = useMemo(() => {
    // Guests in house, plus guests due to arrive today who have not checked in yet.
    const list = scopeBookings.filter((a) => {
      if (a.status === 'cancelled' || a.status === 'checked_out') return false;
      if (a.status !== 'checked_in' && a.checkInDate !== todayStr) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        a.guestName.toLowerCase().includes(q) ||
        a.bookingReference.toLowerCase().includes(q) ||
        (a.guestPhone && a.guestPhone.includes(q)) ||
        (a.roomNumber && a.roomNumber.includes(q))
      );
    });

    // In-house stays first, then upcoming arrivals for today; secondary sort by roomNumber
    return list.sort((a, b) => {
      if (a.status === 'checked_in' && b.status !== 'checked_in') return -1;
      if (a.status !== 'checked_in' && b.status === 'checked_in') return 1;
      return (a.roomNumber || '999').localeCompare(b.roomNumber || '999', undefined, { numeric: true });
    });
  }, [scopeBookings, todayStr, searchQuery]);

  // Check-Out tab: guests who have checked out, latest first.
  const checkedOutList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scopeBookings
      .filter((b) => b.status === 'checked_out')
      .filter(
        (b) =>
          !q ||
          b.guestName.toLowerCase().includes(q) ||
          b.bookingReference.toLowerCase().includes(q) ||
          (b.guestPhone || '').includes(q) ||
          (b.roomNumbers || (b.roomNumber ? [b.roomNumber] : [])).some((n) => n.includes(q))
      )
      .sort(
        (a, b) =>
          Number(b.checkOutDate === todayStr) - Number(a.checkOutDate === todayStr) ||
          b.checkOutDate.localeCompare(a.checkOutDate) ||
          (b.createdAt || '').localeCompare(a.createdAt || '')
      );
  }, [scopeBookings, searchQuery, todayStr]);
  const checkedOutToday = checkedOutList.filter((b) => b.checkOutDate === todayStr).length;

  // Dynamically calculate available rooms for Walk-In dates (strict overlap check)
  const availableRoomsForWalkIn = useMemo(() => {
    return hotelRooms.filter((r) => {
      return isRoomAvailable(r.id, walkInCheckInDate, walkInCheckOutDate);
    });
  }, [hotelRooms, walkInCheckInDate, walkInCheckOutDate, isRoomAvailable]);

  // Rooms chosen for the walk-in (one guest can take several rooms).
  const walkInRoomsWanted = Math.max(1, parseInt(walkInRoomsCount, 10) || 1);
  const selectedWalkInRooms = useMemo(
    () => walkInRoomIds.map((id) => hotelRooms.find((r) => r.id === id)).filter((r): r is Room => !!r),
    [hotelRooms, walkInRoomIds]
  );
  const selectedWalkInRoom = selectedWalkInRooms[0];
  const walkInRoomsReady = selectedWalkInRooms.length === walkInRoomsWanted;
  const walkInRoomNumbers = selectedWalkInRooms.map((r) => r.roomNumber).join(', ');
  const walkInRateSum = selectedWalkInRooms.reduce((sum, r) => sum + (r.ratePerNight || 0), 0);

  // Nights count calculation for Walk-In
  const walkInNights = useMemo(() => {
    try {
      const d1 = new Date(walkInCheckInDate);
      const d2 = new Date(walkInCheckOutDate);
      const diff = Math.round((d2.getTime() - d1.getTime()) / (1000 * 3600 * 24));
      return Math.max(1, diff);
    } catch {
      return 1;
    }
  }, [walkInCheckInDate, walkInCheckOutDate]);

  // Tap a room: for 1 room it switches the choice; for more rooms it adds / removes rooms.
  const handleSelectWalkInRoom = (room: Room) => {
    if (walkInRoomsWanted <= 1) {
      setWalkInRoomIds([room.id]);
      return;
    }
    if (walkInRoomIds.includes(room.id)) {
      setWalkInRoomIds(walkInRoomIds.filter((id) => id !== room.id));
      return;
    }
    if (walkInRoomIds.length >= walkInRoomsWanted) {
      Alert.alert(
        'Rooms Already Chosen',
        `${walkInRoomsWanted} rooms are already selected. Tap a selected room to remove it, or increase "Number of Rooms".`
      );
      return;
    }
    setWalkInRoomIds([...walkInRoomIds, room.id]);
  };

  // Fill the remaining rooms with free ones, in board order.
  const handleAutoPickWalkInRooms = () => {
    const need = walkInRoomsWanted - walkInRoomIds.length;
    if (need <= 0) return;
    const ordered = availableRoomsForWalkIn.filter((r) => !walkInRoomIds.includes(r.id));
    if (ordered.length < need) {
      Alert.alert('Not Enough Rooms', `Only ${ordered.length} more ${ordered.length === 1 ? 'room is' : 'rooms are'} free for these dates.`);
    }
    setWalkInRoomIds([...walkInRoomIds, ...ordered.slice(0, need).map((r) => r.id)]);
  };

  // "Number of Rooms" changed: drop selections beyond the new number.
  const handleWalkInRoomsCountChange = (text: string) => {
    setWalkInRoomsCount(text);
    const n = parseInt(text, 10);
    if (n >= 1 && walkInRoomIds.length > n) setWalkInRoomIds(walkInRoomIds.slice(0, n));
  };

  // Keep only rooms that are still free for the chosen dates.
  useEffect(() => {
    const free = new Set(availableRoomsForWalkIn.map((r) => r.id));
    setWalkInRoomIds((ids) => (ids.every((id) => free.has(id)) ? ids : ids.filter((id) => free.has(id))));
  }, [availableRoomsForWalkIn, walkInRoomIds]);

  // Total = each chosen room's rate x nights.
  useEffect(() => {
    if (!showWalkInModal || selectedWalkInRooms.length === 0) return;
    const total = walkInRateSum * walkInNights;
    setWalkInTotalAmount(String(total));
    setWalkInAdvance(String(total));
  }, [selectedWalkInRooms, walkInRateSum, walkInNights, showWalkInModal]);

  // Open Walk-in Modal with fresh defaults
  const handleWalkInPress = () => {
    if (!viewAll) {
      handleOpenWalkIn();
      return;
    }
    Alert.alert('Walk-in', 'Which hotel is the guest checking in to?', [
      ...hotels.map((h) => ({
        text: h.name,
        onPress: () => {
          setViewAll(false);
          switchHotel(h.id);
          setPendingWalkInHotel(h.id);
        },
      })),
      { text: 'Cancel', style: 'cancel' as const },
    ]);
  };

  const handleOpenWalkIn = () => {
    // Get the latest bookings (another phone may have just booked a room); the room list updates
    // and any room that was taken in the meantime is dropped from the choice.
    refresh().catch(() => {});
    // Only a room that is really free for today/tomorrow (not one held by an advance booking).
    const firstAvail = availableRoomsForWalkIn[0];
    setWalkInGuestName('');
    setWalkInPhone('+91 ');
    setWalkInGuestsCount('2');
    setWalkInCheckInDate(todayStr);
    setWalkInCheckOutDate(tomorrowStr);
    setWalkInRoomsCount('1');
    setWalkInAddress('');
    setWalkInIdNumber('');
    setWalkInNotes('');
    setWalkInPaymentStatus('paid');
    setWalkInIdType('Aadhaar Card');
    setWalkInDocType('id_front');
    walkInDocs.clear();

    if (firstAvail) {
      setWalkInRoomIds([firstAvail.id]);
      setWalkInTotalAmount(firstAvail.ratePerNight.toString());
      setWalkInAdvance(firstAvail.ratePerNight.toString());
    } else {
      setWalkInRoomIds([]);
      setWalkInTotalAmount('2500');
      setWalkInAdvance('2500');
    }

    setShowWalkInModal(true);
  };

  // --- Walk-in Submission Handler ---
  const handleWalkInCheckIn = async () => {
    if (!walkInGuestName.trim()) {
      Alert.alert('Required Field', 'Please enter guest full name');
      return;
    }
    if (!walkInPhone.trim() || walkInPhone.length < 10) {
      Alert.alert('Required Field', 'Please enter a valid 10-digit mobile number');
      return;
    }

    // MANDATE 3: Do not allow check-in without a valid room assignment (every requested room chosen)
    if (!selectedWalkInRoom || !walkInRoomsReady) {
      Alert.alert(
        'Room Selection Required',
        walkInRoomsWanted > 1
          ? `Please choose ${walkInRoomsWanted} rooms (${selectedWalkInRooms.length} chosen so far), or use Auto-pick.`
          : 'Please select a valid vacant room number before completing check-in.'
      );
      return;
    }

    // MANDATE 3: Prevent assigning the same room to overlapping bookings
    const taken = selectedWalkInRooms.filter((r) => !isRoomAvailable(r.id, walkInCheckInDate, walkInCheckOutDate));
    if (taken.length) {
      Alert.alert(
        'Room Not Available',
        `Room ${taken.map((r) => r.roomNumber).join(', ')} is already reserved or occupied during ${walkInCheckInDate} to ${walkInCheckOutDate}. Please select another room.`
      );
      return;
    }

    const isMultiRoom = selectedWalkInRooms.length > 1;
    const roomsText = isMultiRoom ? `Rooms ${walkInRoomNumbers}` : `Room ${selectedWalkInRoom.roomNumber}`;
    const totalAmt = parseFloat(walkInTotalAmount) || walkInRateSum * walkInNights;
    const advanceAmt = parseFloat(walkInAdvance) || 0;
    const payStatus: 'paid' | 'partial' | 'unpaid' = advanceAmt >= totalAmt ? 'paid' : advanceAmt > 0 ? 'partial' : 'unpaid';

    if (walkInSubmitting) return;
    setWalkInSubmitting(true);
    try {
      // Create a confirmed booking and immediately check-in
      const created = await createBooking({
        hotelId: selectedHotel.id,
        guestName: walkInGuestName.trim(),
        guestPhone: walkInPhone.trim(),
        guestEmail: '', // walk-in form has no email field; don't invent one
        roomCategory: 'Room',
        // Several rooms: the server holds them all, checks them all in and makes one bill.
        ...(isMultiRoom
          ? { roomIds: selectedWalkInRooms.map((r) => r.id), totalRooms: selectedWalkInRooms.length }
          : { roomId: selectedWalkInRoom.id, roomNumber: selectedWalkInRoom.roomNumber }),
        checkInDate: walkInCheckInDate,
        checkOutDate: walkInCheckOutDate,
        nightsCount: walkInNights,
        numberOfGuests: parseInt(walkInGuestsCount, 10) || 2,
        status: 'checked_in',
        totalAmount: totalAmt,
        depositPaid: advanceAmt,
        paymentStatus: payStatus,
        specialRequests: `Walk-in Guest. ID: ${walkInIdType} (${walkInIdNumber || 'N/A'}). ${walkInNotes}`.trim(),
        guestKyc: {
          idType: walkInIdType as IdProofType,
          idNumber: walkInIdNumber.trim(),
          cityOfOrigin: walkInAddress.trim(),
          verificationStatus: 'verified',
        },
        idType: walkInIdType,
        idNumber: walkInIdNumber.trim(),
        city: walkInAddress.trim(),
      });

      // Upload the ID proofs selected in the form, now that the booking exists.
      let docResult = { ok: 0, failed: 0 };
      if (walkInDocs.pendingCount > 0 && created?.id) {
        docResult = await walkInDocs.uploadAll('booking', created.id);
      }

      // Switch active tab to Arrivals & In-House view to view the check-in immediately
      setActiveTab('arrivals');
      setShowWalkInModal(false);
      walkInDocs.clear();

      // Reset walk-in input fields
      setWalkInGuestName('');
      setWalkInPhone('+91 ');
      setWalkInNotes('');
      setWalkInAddress('');
      setWalkInIdNumber('');

      Alert.alert(
        'Walk-In Successful',
        `Guest ${walkInGuestName} successfully checked in to ${roomsText} (${selectedHotel.name})!` +
          (docResult.ok > 0 ? `\n\n✓ ${docResult.ok} ID ${docResult.ok === 1 ? 'document' : 'documents'} uploaded.` : '') +
          (docResult.failed > 0
            ? `\n\n⚠ ${docResult.failed} ${docResult.failed === 1 ? 'document' : 'documents'} could not be uploaded. Tap the guest's "ID Documents" button to upload again.`
            : '')
      );
    } catch (err: any) {
      // Someone else may have taken the room: reload so the room list shows what is free now.
      refresh().catch(() => {});
      Alert.alert('Check-In Failed', err.message || 'Unable to complete walk-in check-in.');
    } finally {
      setWalkInSubmitting(false);
    }
  };

  // --- Check-In Existing Arrival Handler ---
  const handleArrivalCheckIn = async (arrival: Booking) => {
    // Group / event booking: check in all its rooms at once.
    const group = arrival.roomIds && arrival.roomIds.length > 1 ? arrival.roomNumbers || [] : [];
    if (group.length > 1) {
      const who = arrival.eventName || arrival.guestName;
      Alert.alert('Check In Group', `Check in ${who} to ${group.length} rooms?\n\n${group.join(', ')}`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Check In',
          onPress: async () => {
            const ok = await checkInGuest(arrival.id, '');
            Alert.alert(
              ok ? 'Check-In Complete' : 'Check-In Failed',
              ok
                ? `${who}: ${group.length} rooms are now occupied.`
                : 'Some of these rooms may still have guests. Check them out first, or change this booking\'s rooms in Advance Booking.'
            );
          },
        },
      ]);
      return;
    }
    if (!arrival.roomId && (arrival.totalRooms || 1) > 1) {
      Alert.alert(
        'Choose Rooms First',
        `This booking needs ${arrival.totalRooms} rooms. Open Advance Booking, tap "Choose Rooms" on it, then check in here.`
      );
      return;
    }
    // If room is already assigned and available, proceed with check-in
    if (arrival.roomId) {
      const isAvail = isRoomAvailable(arrival.roomId, arrival.checkInDate, arrival.checkOutDate, arrival.id);
      if (isAvail || arrival.status === 'checked_in') {
        const success = await checkInGuest(arrival.id, arrival.roomId);
        if (success) {
          Alert.alert('Check-In Complete', `Guest ${arrival.guestName} checked in to Room ${arrival.roomNumber}.`);
        } else {
          Alert.alert('Check-In Failed', 'Unable to check in. Room may be occupied.');
        }
        return;
      }
    }

    // Room not assigned or occupied - require selecting an available room
    setSelectedBookingForReassign(arrival);
    setIsCheckInAction(true);
    setReassignRoomId('');
    setShowReassignModal(true);
  };

  // --- Open Reassign Room Modal ---
  const handleOpenReassignModal = (booking: Booking) => {
    setSelectedBookingForReassign(booking);
    setIsCheckInAction(false);
    setReassignRoomId(booking.roomId || '');
    setShowReassignModal(true);
  };

  // Available rooms for reassign modal
  const availableRoomsForReassign = useMemo(() => {
    if (!selectedBookingForReassign) return [];
    return hotelRooms.filter((r) => {
      return isRoomAvailable(
        r.id,
        selectedBookingForReassign.checkInDate,
        selectedBookingForReassign.checkOutDate,
        selectedBookingForReassign.id
      );
    });
  }, [hotelRooms, selectedBookingForReassign, isRoomAvailable]);

  // Confirm Room Assignment / Reassignment
  const handleConfirmRoomAssignment = async () => {
    if (!selectedBookingForReassign || !reassignRoomId) {
      Alert.alert('Select Room', 'Please select a room to assign.');
      return;
    }

    const targetRoom = hotelRooms.find((r) => r.id === reassignRoomId);
    if (!targetRoom) return;

    if (isCheckInAction) {
      // Check in with this assigned room
      const success = await checkInGuest(selectedBookingForReassign.id, targetRoom.id);
      setShowReassignModal(false);
      if (success) {
        Alert.alert(
          'Check-In Successful',
          `Room ${targetRoom.roomNumber} assigned and guest ${selectedBookingForReassign.guestName} checked in!`
        );
      } else {
        Alert.alert('Error', 'Failed to complete check-in for this room.');
      }
    } else {
      // Reassign room
      const res = await reassignRoom(selectedBookingForReassign.id, targetRoom.id);
      setShowReassignModal(false);
      if (res.success) {
        Alert.alert(
          'Room Reassigned',
          `Booking for ${selectedBookingForReassign.guestName} reassigned to Room ${targetRoom.roomNumber}.`
        );
      } else {
        Alert.alert('Reassignment Failed', res.message || 'Room is not available.');
      }
    }
  };

  const checkoutRoomLabel =
    activeCheckOutRoom
      ? `Room ${activeCheckOutRoom.roomNumber}`
      : activeCheckOutBooking?.roomNumbers && activeCheckOutBooking.roomNumbers.length
      ? `Rooms ${activeCheckOutBooking.roomNumbers.join(', ')}`
      : 'Room';

  // A guest's buttons: switch to the guest's hotel first when needed, then run the action
  // (the effect below runs it once the hotel has switched).
  const forGuest = (b: Booking, kind: 'checkin' | 'checkout' | 'reassign') => {
    if (b.hotelId !== selectedHotel.id) {
      switchHotel(b.hotelId);
      setPendingGuestAction({ bookingId: b.id, hotelId: b.hotelId, kind });
      return;
    }
    if (kind === 'checkin') handleArrivalCheckIn(b);
    else if (kind === 'checkout') openCheckOutModal(b);
    else handleOpenReassignModal(b);
  };
  useEffect(() => {
    if (pendingGuestAction && selectedHotel.id === pendingGuestAction.hotelId) {
      const b = scopeBookings.find((x) => x.id === pendingGuestAction.bookingId);
      setPendingGuestAction(null);
      if (b) forGuest(b, pendingGuestAction.kind);
    }
    if (pendingWalkInHotel && !viewAll && selectedHotel.id === pendingWalkInHotel) {
      setPendingWalkInHotel(null);
      handleOpenWalkIn();
    }
  });

  // --- Check-out Modal Opener ---
  const openCheckOutModal = (booking: Booking) => {
    setActiveCheckOutBooking(booking);
    const assignedRoom = hotelRooms.find((r) => r.id === booking.roomId || r.roomNumber === booking.roomNumber);
    setActiveCheckOutRoom(assignedRoom || null);
    setExtraItems([]);
    setDiscountAmount('0');
    setPaymentMode('UPI');
    setShowCheckOutModal(true);
  };

  // Check-out calculation (Rent + Extras - Discount + GST - Advance)
  const folioCalc = useMemo(() => {
    if (!activeCheckOutBooking) return { rent: 0, extras: 0, subtotal: 0, discount: 0, tax: 0, advance: 0, balance: 0 };

    const rent = activeCheckOutBooking.totalAmount || 2500;
    const extras = extraItems.reduce((sum, item) => sum + item.amount, 0);
    const disc = parseFloat(discountAmount) || 0;
    const taxable = Math.max(0, rent + extras - disc);
    const tax = Math.round(taxable * GST_RATE);
    const advance = activeCheckOutBooking.depositPaid || 0;
    const balance = Math.max(0, taxable + tax - advance);

    return { rent, extras, subtotal: rent + extras, discount: disc, tax, advance, balance };
  }, [activeCheckOutBooking, extraItems, discountAmount]);

  const handleAddExtraItem = () => {
    if (!newExtraName.trim() || !newExtraAmount.trim()) return;
    const amt = parseFloat(newExtraAmount) || 0;
    setExtraItems((prev) => [...prev, { id: `${Date.now()}`, name: newExtraName, amount: amt }]);
    setNewExtraName('');
    setNewExtraAmount('');
  };

  const handleConfirmCheckOut = async () => {
    if (!activeCheckOutBooking) return;

    await checkOutGuest(activeCheckOutBooking.id);

    setShowCheckOutModal(false);
    Alert.alert(
      'Checkout Settled',
      `Payment of ${formatCurrency(folioCalc.balance)} recorded via ${paymentMode}.\n\n${checkoutRoomLabel} ${(activeCheckOutBooking?.roomIds?.length || 0) > 1 ? 'are' : 'is'} available again.`
    );
  };

  // One-tap Cleaning -> Available transition
  const handleMarkCleanAndAvailable = async (roomId: string, roomNum: string) => {
    await updateRoomStatus(roomId, 'available', 'clean');
    Alert.alert('Room Cleaned', `Room ${roomNum} is now inspected and Available for check-in.`);
  };

  // Guest register export (admin-only): opens the hotel / period / fields chooser.
  const [exporting] = useState<boolean>(false);
  const [showExport, setShowExport] = useState<boolean>(false);
  const isAdmin = currentUser?.role === 'ADMIN';
  const handleExportGuests = () => setShowExport(true);

  return (
    <SafeAreaView style={styles.safeArea}>
      <Header
        title={currentScreen === 'rooms' ? 'Room Management' : 'Check-In & Check-Out'}
        subtitle={`${viewAll ? 'All Hotels' : selectedHotel.name} • ${boardRooms.length} Rooms`}
        hotelBadge={`${boardFree} AVAILABLE`}
        showBack
        onBack={goBack}
        rightAction={
          <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
            {isAdmin && (
              <TouchableOpacity
                style={styles.exportHeaderBtn}
                onPress={handleExportGuests}
                disabled={exporting}
                activeOpacity={0.8}
              >
                <Icon name="download" size={13} color={colors.primaryNavy} />
                <Text style={styles.exportHeaderBtnText}>Excel</Text>
              </TouchableOpacity>
            )}
            <Button
              title="+ Walk-in"
              size="sm"
              variant="primary"
              onPress={handleWalkInPress}
            />
          </View>
        }
      />

      {/* Admin: which hotel to show (or all hotels together) */}
      {canPickHotel ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.hotelChipScroll}
          contentContainerStyle={styles.hotelChipRow}
        >
          {[{ id: 'all', name: 'All Hotels' }, ...hotels].map((h) => {
            const active = h.id === 'all' ? viewAll : !viewAll && selectedHotel.id === h.id;
            const count = h.id === 'all' ? allRooms.length : allRooms.filter((r) => r.hotelId === h.id).length;
            return (
              <TouchableOpacity
                key={h.id}
                style={[styles.hotelChip, active && styles.hotelChipActive]}
                onPress={() => {
                  if (h.id === 'all') setViewAll(true);
                  else {
                    setViewAll(false);
                    switchHotel(h.id);
                  }
                }}
              >
                <Text style={[styles.hotelChipText, active && styles.hotelChipTextActive]}>
                  {h.name} ({count})
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      ) : null}

      {/* Tabs: Check-In / Check-Out (the room grid is shown on its own under Room Management) */}
      {!isRoomsView ? (
        <View style={styles.tabContainer}>
          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'arrivals' && styles.tabBtnActive]}
            onPress={() => setActiveTab('arrivals')}
          >
            <Text style={[styles.tabText, activeTab === 'arrivals' && styles.tabTextActive]}>
              Check-In ({filteredArrivals.length})
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, activeTab === 'checkouts' && styles.tabBtnActive]}
            onPress={() => setActiveTab('checkouts')}
          >
            <Text style={[styles.tabText, activeTab === 'checkouts' && styles.tabTextActive]}>
              Check-Out ({checkedOutList.length})
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Search Input (guest lists only; the room board shows every room) */}
        {activeTab !== 'inventory' ? (
          <Input
            placeholder="Search guest name, room or booking ref..."
            value={searchQuery}
            onChangeText={setSearchQuery}
            leftIcon="key"
            containerStyle={styles.searchBar}
          />
        ) : null}

        {/* ============================================================== */}
        {/* ARRIVALS & ACTIVE STAYS VIEW                                   */}
        {/* ============================================================== */}
        {activeTab === 'arrivals' && (
          <View>
            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionTitle}>TODAY'S GUESTS & ARRIVALS</Text>
              <Text style={styles.sectionCounter}>{filteredArrivals.length} Stays</Text>
            </View>

            {filteredArrivals.length === 0 ? (
              <Card padding="lg" variant="elevated" style={styles.emptyCard}>
                <Icon name="calendar" size={32} color={colors.textMuted} />
                <Text style={styles.emptyTitle}>No arrivals or stays found</Text>
                <Text style={styles.emptySub}>
                  No bookings scheduled for today or matching your search.
                </Text>
              </Card>
            ) : (
              filteredArrivals.map((arrival) => {
                const isCheckedIn = arrival.status === 'checked_in';
                const groupRooms = arrival.roomIds && arrival.roomIds.length > 1 ? arrival.roomNumbers || [] : [];
                const isGroup = groupRooms.length > 1;

                return (
                  <Card key={arrival.id} padding="lg" variant="elevated" style={styles.stayCard}>
                    <View style={styles.stayTop}>
                      <View style={styles.stayIdentity}>
                        <View style={styles.guestTitleRow}>
                          <Text style={styles.guestName}>{arrival.guestName}</Text>
                          {arrival.guestPhone ? (
                            <Text style={styles.guestPhoneText}>
                              • {arrival.guestPhone}
                            </Text>
                          ) : null}
                        </View>
                        <Text style={styles.stayMeta}>
                          {arrival.bookingReference}
                          {viewAll ? ` • ${hotelNameOf(arrival.hotelId)}` : ''}
                        </Text>
                        <Text style={styles.stayDates}>
                          Check-In: {arrival.checkInDate}, {hotelCheckIn} • Check-Out: {arrival.checkOutDate}, {hotelCheckOut} ({arrival.nightsCount}N)
                        </Text>
                        <View style={styles.roomTagRow}>
                          <Icon name="bed" size={14} color={arrival.roomNumber || isGroup ? '#1E40AF' : '#DC2626'} />
                          <Text style={[styles.roomBadgeText, { color: arrival.roomNumber || isGroup ? '#1E40AF' : '#DC2626' }]}>
                            {isGroup
                              ? `Rooms (${groupRooms.length}): ${groupRooms.join(', ')}`
                              : arrival.roomNumber
                              ? `Assigned: Room ${arrival.roomNumber}`
                              : (arrival.totalRooms || 1) > 1
                              ? `${arrival.totalRooms} rooms needed • rooms not chosen yet`
                              : 'Room NOT Assigned'}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.badgesCol}>
                        <Badge
                          label={isCheckedIn ? 'IN HOUSE' : 'ARRIVAL DUE'}
                          variant={isCheckedIn ? 'success' : 'warning'}
                          size="sm"
                        />
                        {isCheckedIn && arrival.checkOutDate <= todayStr ? (
                          // Their check-out day has come: the room already counts as free.
                          <Badge label="CHECK-OUT DUE" variant="error" size="sm" />
                        ) : null}
                        <View style={{ marginTop: 4 }}>
                          <Badge
                            label={(arrival.paymentStatus || (arrival.depositPaid >= arrival.totalAmount ? 'paid' : 'partial')).toUpperCase()}
                            variant={
                              arrival.paymentStatus === 'paid' || (!arrival.paymentStatus && arrival.depositPaid >= arrival.totalAmount)
                                ? 'success'
                                : arrival.depositPaid > 0
                                ? 'warning'
                                : 'error'
                            }
                            size="sm"
                          />
                        </View>
                      </View>
                    </View>

                    <View style={styles.stayBottom}>
                      <View>
                        <Text style={styles.folioAmount}>Total: {formatCurrency(arrival.totalAmount)}</Text>
                        <Text style={styles.advancePaidText}>
                          Advance: {formatCurrency(arrival.depositPaid)}
                        </Text>
                      </View>

                      <View style={styles.actionButtonGroup}>
                        {/* Reassign Room Button (single-room bookings; group rooms are changed in Advance Booking) */}
                        {!isGroup && (arrival.totalRooms || 1) <= 1 ? (
                          <TouchableOpacity
                            style={styles.reassignBtn}
                            onPress={() => forGuest(arrival, 'reassign')}
                          >
                            <Text style={styles.reassignBtnText}>
                              {arrival.roomNumber ? 'Reassign Room' : 'Assign Room'}
                            </Text>
                          </TouchableOpacity>
                        ) : null}

                        {isCheckedIn ? (
                          <Button
                            title="Check-Out & Settle"
                            size="sm"
                            variant="outline"
                            onPress={() => forGuest(arrival, 'checkout')}
                          />
                        ) : (
                          <Button
                            title="Check-In Guest"
                            size="sm"
                            variant="primary"
                            onPress={() => forGuest(arrival, 'checkin')}
                          />
                        )}
                      </View>
                    </View>

                    {/* Guest ID proofs (private storage) */}
                    <TouchableOpacity style={styles.idDocsBtn} onPress={() => setDocsBooking(arrival)}>
                      <Icon name="file-text" size={14} color={colors.primaryNavy} />
                      <Text style={styles.idDocsBtnText}>ID Documents</Text>
                    </TouchableOpacity>
                  </Card>
                );
              })
            )}
          </View>
        )}

        {/* ============================================================== */}
        {/* CHECK-OUT TAB: guests who have checked out (list only)         */}
        {/* ============================================================== */}
        {activeTab === 'checkouts' && (
          <View>
            <View style={styles.sectionHeaderRow}>
              <Text style={styles.sectionTitle}>CHECKED-OUT GUESTS</Text>
              <Text style={styles.sectionCounter}>
                {checkedOutToday} today • {checkedOutList.length} in all
              </Text>
            </View>

            {checkedOutList.length === 0 ? (
              <Card padding="lg" variant="elevated" style={styles.emptyCard}>
                <Icon name="log-out" size={32} color={colors.textMuted} />
                <Text style={styles.emptyTitle}>No check-outs found</Text>
                <Text style={styles.emptySub}>Guests appear here after they check out.</Text>
              </Card>
            ) : (
              checkedOutList.map((b) => (
                <Card key={b.id} padding="lg" variant="elevated" style={styles.stayCard}>
                  <View style={styles.stayTop}>
                    <View style={styles.stayIdentity}>
                      <View style={styles.guestTitleRow}>
                        <Text style={styles.guestName}>{b.guestName}</Text>
                        {b.guestPhone ? <Text style={styles.guestPhoneText}>• {b.guestPhone}</Text> : null}
                      </View>
                      <Text style={styles.stayMeta}>
                        {bookingRoomsLabel(b)}
                        {viewAll ? ` • ${hotelNameOf(b.hotelId)}` : ''}
                      </Text>
                      <Text style={styles.stayDates}>
                        Stayed: {b.checkInDate} → {b.checkOutDate}
                      </Text>
                    </View>
                    <Badge
                      label={b.checkOutDate === todayStr ? 'LEFT TODAY' : 'CHECKED OUT'}
                      variant={b.checkOutDate === todayStr ? 'warning' : 'neutral'}
                      size="sm"
                    />
                  </View>
                </Card>
              ))
            )}
          </View>
        )}

        {/* ============================================================== */}
        {/* ROOM DIRECTORY & CLEANING LIFECYCLE VIEW                       */}
        {/* ============================================================== */}
        {activeTab === 'inventory' && (
          <View>
            {/* Room board: every room, simply available or not today */}
            <View style={styles.roomSummaryRow}>
              <View style={[styles.roomSummaryPill, styles.roomTileFree]}>
                <Text style={[styles.roomSummaryNum, styles.roomTileNumFree]}>{boardFree}</Text>
                <Text style={styles.roomSummaryLabel}>Available</Text>
              </View>
              <View style={[styles.roomSummaryPill, styles.roomTileTaken]}>
                <Text style={[styles.roomSummaryNum, styles.roomTileNumTaken]}>{roomStates.size}</Text>
                <Text style={styles.roomSummaryLabel}>Not available</Text>
              </View>
            </View>
            <Text style={styles.roomBoardHint}>
              Tap a room to see who has it. A room is available again on its guest's check-out date.
            </Text>

            {roomFloors.map((g) => (
              <View key={g.key} style={{ marginBottom: spacing.md }}>
                {viewAll && g.firstOfHotel ? (
                  <Text style={styles.hotelBoardTitle}>
                    {hotelNameOf(g.hotelId)} • {boardRooms.filter((r) => r.hotelId === g.hotelId).length} rooms
                  </Text>
                ) : null}
                <View style={styles.floorHeader}>
                  <Text style={styles.floorHeaderText}>{floorLabel(g.floor)}</Text>
                  <Text style={styles.floorHeaderCount}>
                    {g.rooms.length} {g.rooms.length === 1 ? 'room' : 'rooms'}
                  </Text>
                </View>
                <View style={styles.roomTileGrid}>
                  {g.rooms.map((room) => {
                    const st = roomStates.get(room.id);
                    return (
                      <TouchableOpacity
                        key={room.id}
                        style={[styles.roomTile, st ? styles.roomTileTaken : styles.roomTileFree]}
                        activeOpacity={0.7}
                        onPress={() => showRoomInfo(room)}
                      >
                        <Text style={[styles.roomTileNum, st ? styles.roomTileNumTaken : styles.roomTileNumFree]}>
                          {room.roomNumber}
                        </Text>
                        <Text style={[styles.roomTileState, st ? styles.roomTileNumTaken : styles.roomTileNumFree]} numberOfLines={1}>
                          {st ? (st.state === 'occupied' ? 'Occupied' : 'Booked') : 'Available'}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {/* ============================================================== */}
      {/* WALK-IN CHECK-IN MODAL (ALL 12 MANDATED FIELDS)                */}
      {/* ============================================================== */}
      <ExportGuestsModal
        visible={showExport}
        onClose={() => setShowExport(false)}
        hotels={hotels}
        initialHotelId={selectedHotel.id}
      />

      <DocumentsModal
        visible={!!docsBooking}
        onClose={() => setDocsBooking(null)}
        entityType="booking"
        entityId={docsBooking?.id ?? ''}
        title={`ID Documents • ${docsBooking?.guestName ?? ''}`}
        subtitle={docsBooking ? `${docsBooking.bookingReference} • ${bookingRoomsLabel(docsBooking)}` : undefined}
      />

      <Modal
        visible={showWalkInModal}
        animationType="slide"
        transparent
        onRequestClose={() => !walkInSubmitting && setShowWalkInModal(false)}
        onShow={() => {
          setWalkInLayoutKey((k) => k + 1);
          // ...and once more after the slide-in animation, when Android has the final size.
          setTimeout(() => setWalkInRelayout((n) => n + 1), 450);
        }}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[styles.modalOverlay, styles.walkInOverlay, { paddingTop: walkInTopGap }]}
        >
          <View style={[styles.modalCard, { height: walkInCardHeight, maxHeight: walkInCardHeight }]}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Walk-In Room Booking & Check-In</Text>
                <Text style={styles.modalSub}>{selectedHotel.name}</Text>
              </View>
              <TouchableOpacity onPress={() => setShowWalkInModal(false)}>
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView
              key={`walkin-${walkInLayoutKey}`}
              style={styles.walkInScroll}
              contentContainerStyle={[styles.walkInScrollContent, { paddingBottom: spacing.xl + (walkInRelayout % 2) }]}
              showsVerticalScrollIndicator
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
            >
              {/* Field 1: Guest Full Name */}
              <Input
                label="1. Guest Full Name *"
                placeholder="e.g. Suresh Singhal"
                value={walkInGuestName}
                onChangeText={setWalkInGuestName}
              />

              {/* Field 2: Mobile Number */}
              <Input
                label="2. Mobile Number *"
                placeholder="+91 98290 12345"
                value={walkInPhone}
                onChangeText={setWalkInPhone}
                keyboardType="phone-pad"
              />

              {/* Field 3: Number of Guests & Field 8: Number of Rooms */}
              <View style={styles.halfRow}>
                <Input
                  label="3. Number of Guests *"
                  placeholder="2"
                  value={walkInGuestsCount}
                  onChangeText={setWalkInGuestsCount}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
                <Input
                  label="8. Number of Rooms *"
                  value={walkInRoomsCount}
                  onChangeText={handleWalkInRoomsCountChange}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
              </View>

              {/* Field 4: Check-in Date & Field 5: Check-out Date */}
              <View style={styles.halfRow}>
                <Input
                  label={`4. Check-in Date (${hotelCheckIn}) *`}
                  placeholder="YYYY-MM-DD"
                  value={walkInCheckInDate}
                  onChangeText={setWalkInCheckInDate}
                  containerStyle={styles.halfInput}
                />
                <Input
                  label={`5. Check-out Date (${hotelCheckOut}) *`}
                  placeholder="YYYY-MM-DD"
                  value={walkInCheckOutDate}
                  onChangeText={setWalkInCheckOutDate}
                  containerStyle={styles.halfInput}
                />
              </View>

              {/* DYNAMIC ROOM SELECTION (FIELDS 6 & 7) */}
              <View style={styles.roomSelectContainer}>
                <View style={styles.roomSelectHeader}>
                  <Text style={styles.formSectionLabel}>
                    {walkInRoomsWanted > 1 ? `7. Select ${walkInRoomsWanted} Rooms *` : '7. Select Available Room Number *'} (
                    {availableRoomsForWalkIn.length} Available)
                  </Text>
                  <Text style={styles.roomSelectHint}>
                    Dates: {walkInCheckInDate} to {walkInCheckOutDate} ({walkInNights} {walkInNights === 1 ? 'Night' : 'Nights'})
                  </Text>
                </View>

                {walkInRoomsWanted > 1 ? (
                  <View style={styles.multiRoomRow}>
                    <Text style={styles.multiRoomText}>
                      {selectedWalkInRooms.length} of {walkInRoomsWanted} chosen. Tap rooms to add or remove them.
                    </Text>
                    {selectedWalkInRooms.length < walkInRoomsWanted && availableRoomsForWalkIn.length > 0 ? (
                      <TouchableOpacity style={styles.autoPickBtn} onPress={handleAutoPickWalkInRooms}>
                        <Icon name="check-circle" size={14} color={colors.accentBlue} />
                        <Text style={styles.autoPickText}>Auto-pick {walkInRoomsWanted - selectedWalkInRooms.length}</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : null}

                {availableRoomsForWalkIn.length === 0 ? (
                  <View style={styles.noRoomsNotice}>
                    <Icon name="alert-circle" size={18} color="#DC2626" />
                    <Text style={styles.noRoomsText}>
                      No rooms are available for the selected dates. Please adjust dates.
                    </Text>
                  </View>
                ) : (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.roomPickScroll}>
                    {availableRoomsForWalkIn.map((r) => {
                      const isPicked = walkInRoomIds.includes(r.id);
                      return (
                        <TouchableOpacity
                          key={r.id}
                          style={[styles.roomPickChip, isPicked && styles.roomPickChipActive]}
                          onPress={() => handleSelectWalkInRoom(r)}
                        >
                          <Text style={[styles.roomPickNum, isPicked && styles.roomPickNumActive]}>
                            Room {r.roomNumber}
                          </Text>
                          <Text style={styles.roomPickRate}>{floorLabel(r.floor)}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                )}

                {/* Selected Room(s) Banner */}
                {selectedWalkInRoom && walkInRoomsWanted === 1 ? (
                  <View style={styles.selectedRoomBanner}>
                    <Icon name="check-circle" size={16} color="#059669" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.selectedRoomText}>
                        Selected Room: <Text style={{ fontWeight: '800' }}>Room {selectedWalkInRoom.roomNumber}</Text>
                      </Text>
                      <Text style={styles.selectedRoomSub}>
                        {floorLabel(selectedWalkInRoom.floor)}
                      </Text>
                    </View>
                  </View>
                ) : selectedWalkInRooms.length > 0 ? (
                  <View style={walkInRoomsReady ? styles.selectedRoomBanner : styles.unselectedRoomBanner}>
                    <Icon
                      name={walkInRoomsReady ? 'check-circle' : 'alert-triangle'}
                      size={16}
                      color={walkInRoomsReady ? '#059669' : '#D97706'}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={walkInRoomsReady ? styles.selectedRoomText : styles.unselectedRoomText}>
                        Selected Rooms: <Text style={{ fontWeight: '800' }}>{walkInRoomNumbers}</Text>
                      </Text>
                      <Text style={walkInRoomsReady ? styles.selectedRoomSub : styles.unselectedRoomText}>
                        {selectedWalkInRooms.length} of {walkInRoomsWanted} rooms
                        {walkInRoomsReady ? '' : ` • choose ${walkInRoomsWanted - selectedWalkInRooms.length} more`}
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View style={styles.unselectedRoomBanner}>
                    <Icon name="alert-triangle" size={16} color="#D97706" />
                    <Text style={styles.unselectedRoomText}>
                      {walkInRoomsWanted > 1
                        ? `Tap ${walkInRoomsWanted} rooms above, or use Auto-pick.`
                        : 'Please tap an available room chip above to assign.'}
                    </Text>
                  </View>
                )}
              </View>

              {/* Field 9: Advance Payment & Field 10: Total Amount */}
              <View style={styles.halfRow}>
                <Input
                  label="10. Total Amount (₹) *"
                  value={walkInTotalAmount}
                  onChangeText={setWalkInTotalAmount}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
                <Input
                  label="9. Advance Payment (₹) *"
                  value={walkInAdvance}
                  onChangeText={setWalkInAdvance}
                  keyboardType="numeric"
                  containerStyle={styles.halfInput}
                />
              </View>

              {/* Field 11: Payment Status Selector */}
              <Text style={styles.formSectionLabel}>11. Payment Status *</Text>
              <View style={styles.payStatusRow}>
                {(['paid', 'partial', 'unpaid'] as const).map((st) => (
                  <TouchableOpacity
                    key={st}
                    style={[
                      styles.payStatusBtn,
                      walkInPaymentStatus === st && styles.payStatusBtnActive,
                    ]}
                    onPress={() => setWalkInPaymentStatus(st)}
                  >
                    <Text
                      style={[
                        styles.payStatusText,
                        walkInPaymentStatus === st && styles.payStatusTextActive,
                      ]}
                    >
                      {st.toUpperCase()}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {/* Field 12: Notes & Identification */}
              <Input
                label="12. Notes & Special Requests"
                placeholder="e.g. Early check-in requested, Jain breakfast"
                value={walkInNotes}
                onChangeText={setWalkInNotes}
                multiline
              />

              <Input
                label="Guest Address"
                placeholder="City, State"
                value={walkInAddress}
                onChangeText={setWalkInAddress}
              />

              <Text style={styles.formSectionLabel}>ID Type</Text>
              <View style={styles.idTypeRow}>
                {(['Aadhaar Card', 'Passport', 'Driving License', 'Voter ID'] as const).map((t) => (
                  <TouchableOpacity
                    key={t}
                    style={[styles.idTypeChip, walkInIdType === t && styles.idTypeChipActive]}
                    onPress={() => setWalkInIdType(t)}
                  >
                    <Text style={[styles.idTypeText, walkInIdType === t && styles.idTypeTextActive]}>{t}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Input
                label="ID Number"
                placeholder="e.g. 4821 9920 1120"
                value={walkInIdNumber}
                onChangeText={setWalkInIdNumber}
              />

              {/* ID proof upload */}
              <View style={styles.idDocsBox}>
                <Text style={styles.formSectionLabel}>Upload {walkInIdType} (photo or PDF)</Text>
                <Text style={styles.idDocsHint}>
                  Choose the side, then tap Camera, Gallery or PDF. For Aadhaar, use the masked copy.
                </Text>
                <View style={styles.idTypeRow}>
                  {([
                    ['id_front', 'Front side'],
                    ['id_back', 'Back side'],
                  ] as const).map(([id, label]) => (
                    <TouchableOpacity
                      key={id}
                      style={[styles.idTypeChip, walkInDocType === id && styles.idTypeChipActive]}
                      onPress={() => setWalkInDocType(id)}
                    >
                      <Text style={[styles.idTypeText, walkInDocType === id && styles.idTypeTextActive]}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <AttachButtons
                  onPick={(src) => walkInDocs.add(src, walkInDocType)}
                  disabled={walkInSubmitting || walkInDocs.preparing}
                />
                {walkInDocs.preparing ? <Text style={[styles.idDocsHint, { marginTop: spacing.sm }]}>Preparing file…</Text> : null}
                {walkInDocs.items.length > 0 ? (
                  <View style={{ marginTop: spacing.sm }}>
                    <AttachmentList items={walkInDocs.items} onRemove={walkInDocs.remove} />
                    {walkInDocs.pendingCount > 0 ? (
                      <View style={styles.idDocsPendingNote}>
                        <Icon name="info" size={14} color={colors.info} />
                        <Text style={styles.idDocsPendingText}>
                          {walkInDocs.pendingCount} {walkInDocs.pendingCount === 1 ? 'file is' : 'files are'} ready. They
                          upload when you press the "Check-In & Upload" button below.
                        </Text>
                      </View>
                    ) : null}
                  </View>
                ) : null}
              </View>

              <Button
                title={
                  walkInSubmitting
                    ? walkInDocs.uploading
                      ? 'Uploading ID documents…'
                      : 'Checking in…'
                    : !walkInRoomsReady
                    ? walkInRoomsWanted > 1
                      ? `Choose ${walkInRoomsWanted - selectedWalkInRooms.length} More ${
                          walkInRoomsWanted - selectedWalkInRooms.length === 1 ? 'Room' : 'Rooms'
                        }`
                      : 'Select Room to Check-In'
                    : walkInDocs.pendingCount > 0
                    ? `Check-In & Upload ${walkInDocs.pendingCount} ${walkInDocs.pendingCount === 1 ? 'Document' : 'Documents'}`
                    : selectedWalkInRooms.length > 1
                    ? `Check-In to Rooms ${walkInRoomNumbers}`
                    : `Check-In to Room ${selectedWalkInRoom?.roomNumber ?? ''}`
                }
                icon={walkInDocs.pendingCount > 0 && !walkInSubmitting ? 'upload' : undefined}
                onPress={handleWalkInCheckIn}
                variant="primary"
                size="lg"
                style={styles.modalSaveBtn}
                loading={walkInSubmitting}
                disabled={!walkInRoomsReady || walkInSubmitting}
              />
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
        {walkInDocs.cameraElement}
      </Modal>

      {/* ============================================================== */}
      {/* ROOM ASSIGNMENT & REASSIGNMENT MODAL                           */}
      {/* ============================================================== */}
      <Modal visible={showReassignModal} animationType="slide" transparent>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>
                  {isCheckInAction ? 'Assign Room & Check-In' : 'Reassign Room'}
                </Text>
                <Text style={styles.modalSub}>
                  {selectedBookingForReassign?.guestName} • Stay: {selectedBookingForReassign?.checkInDate} to {selectedBookingForReassign?.checkOutDate}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowReassignModal(false)}>
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false} nestedScrollEnabled>
              <Text style={styles.formSectionLabel}>
                Available Rooms for these dates ({availableRoomsForReassign.length})
              </Text>

              {availableRoomsForReassign.length === 0 ? (
                <View style={styles.noRoomsNotice}>
                  <Icon name="alert-circle" size={18} color="#DC2626" />
                  <Text style={styles.noRoomsText}>
                    No rooms are currently available for this stay period.
                  </Text>
                </View>
              ) : (
                <View style={styles.reassignGrid}>
                  {availableRoomsForReassign.map((r) => {
                    const isSelected = reassignRoomId === r.id;
                    return (
                      <TouchableOpacity
                        key={r.id}
                        style={[styles.reassignRoomCard, isSelected && styles.reassignRoomCardSelected]}
                        onPress={() => setReassignRoomId(r.id)}
                      >
                        <Text style={[styles.reassignRoomNum, isSelected && styles.reassignRoomNumSelected]}>
                          Room {r.roomNumber}
                        </Text>
                        <Text style={styles.reassignRoomRate}>₹{r.ratePerNight}/night • {floorLabel(r.floor)}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}

              <Button
                title={isCheckInAction ? 'Confirm Assignment & Check-In' : 'Save Room Reassignment'}
                onPress={handleConfirmRoomAssignment}
                variant="primary"
                size="lg"
                style={styles.modalSaveBtn}
                disabled={!reassignRoomId}
              />
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ============================================================== */}
      {/* CHECK-OUT FOLIO SETTLEMENT MODAL                               */}
      {/* ============================================================== */}
      <Modal visible={showCheckOutModal} animationType="slide" transparent>
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Check-Out & Final Bill</Text>
                <Text style={styles.modalSub}>
                  {checkoutRoomLabel} • {activeCheckOutBooking?.guestName}
                </Text>
              </View>
              <TouchableOpacity onPress={() => setShowCheckOutModal(false)}>
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {/* Extra Items List */}
              <Text style={styles.formSectionLabel}>Extra Charges (optional)</Text>
              {extraItems.map((item) => (
                <View key={item.id} style={styles.extraItemRow}>
                  <Text style={styles.extraItemName}>• {item.name}</Text>
                  <Text style={styles.extraItemAmt}>{formatCurrency(item.amount)}</Text>
                </View>
              ))}

              {/* Add Extra Charge Input */}
              <View style={styles.addExtraRow}>
                <Input
                  placeholder="Add item (e.g. Extra Water, Lunch)"
                  value={newExtraName}
                  onChangeText={setNewExtraName}
                  containerStyle={{ flex: 2, marginRight: spacing.xs }}
                />
                <Input
                  placeholder="Amount ₹"
                  value={newExtraAmount}
                  onChangeText={setNewExtraAmount}
                  keyboardType="numeric"
                  containerStyle={{ flex: 1, marginRight: spacing.xs }}
                />
                <Button title="Add" size="sm" variant="outline" onPress={handleAddExtraItem} />
              </View>

              <Input
                label="Discount Amount (₹)"
                placeholder="0"
                value={discountAmount}
                onChangeText={setDiscountAmount}
                keyboardType="numeric"
              />

              {/* BILL CALCULATION SUMMARY */}
              <View style={styles.billBox}>
                <View style={styles.billRow}>
                  <Text style={styles.billLabel}>Base Room Rent Total:</Text>
                  <Text style={styles.billVal}>{formatCurrency(folioCalc.rent)}</Text>
                </View>
                {folioCalc.extras > 0 && (
                  <View style={styles.billRow}>
                    <Text style={styles.billLabel}>Extra Charges:</Text>
                    <Text style={styles.billVal}>+ {formatCurrency(folioCalc.extras)}</Text>
                  </View>
                )}
                {folioCalc.discount > 0 && (
                  <View style={styles.billRow}>
                    <Text style={[styles.billLabel, { color: colors.error }]}>Discount Applied:</Text>
                    <Text style={[styles.billVal, { color: colors.error }]}>
                      − {formatCurrency(folioCalc.discount)}
                    </Text>
                  </View>
                )}
                <View style={styles.billRow}>
                  <Text style={styles.billLabel}>{GST_LABEL}:</Text>
                  <Text style={styles.billVal}>+ {formatCurrency(folioCalc.tax)}</Text>
                </View>
                <View style={styles.billRow}>
                  <Text style={[styles.billLabel, { color: '#047857' }]}>Advance Paid at Check-in:</Text>
                  <Text style={[styles.billVal, { color: '#047857' }]}>
                    − {formatCurrency(folioCalc.advance)}
                  </Text>
                </View>
                <View style={[styles.billRow, styles.finalBalanceRow]}>
                  <Text style={styles.finalBalanceLabel}>Remaining Balance Due:</Text>
                  <Text style={styles.finalBalanceVal}>{formatCurrency(folioCalc.balance)}</Text>
                </View>
              </View>

              {/* Payment Mode Selector */}
              <Text style={styles.formSectionLabel}>Settlement Payment Mode *</Text>
              <View style={styles.payModeRow}>
                {(['UPI', 'Cash', 'Card'] as const).map((m) => (
                  <TouchableOpacity
                    key={m}
                    style={[styles.payModeBtn, paymentMode === m && styles.payModeBtnActive]}
                    onPress={() => setPaymentMode(m)}
                  >
                    <Text style={[styles.payModeText, paymentMode === m && styles.payModeTextActive]}>
                      {m}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Button
                title={`Settle ${formatCurrency(folioCalc.balance)} & Complete Checkout`}
                onPress={handleConfirmCheckOut}
                variant="primary"
                size="lg"
                style={styles.modalSaveBtn}
              />
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  idDocsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: borderRadius.full,
    backgroundColor: colors.primaryTint,
  },
  idDocsBtnText: {
    ...typography.captionMedium,
    color: colors.primaryNavy,
  },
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
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: '#E2E8F0',
  },
  tabBtn: {
    flex: 1,
    paddingVertical: spacing.sm,
    alignItems: 'center',
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  tabBtnActive: {
    borderBottomColor: colors.primaryNavy,
  },
  tabText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  tabTextActive: {
    color: colors.primaryNavy,
    fontWeight: '700',
  },
  searchBar: {
    marginBottom: spacing.sm,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: spacing.sm,
  },
  sectionTitle: {
    ...typography.caption,
    color: colors.textMuted,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  sectionCounter: {
    ...typography.caption,
    color: colors.primaryNavy,
    fontWeight: '700',
  },
  cleanHint: {
    ...typography.caption,
    color: '#059669',
    fontWeight: '600',
  },
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
    backgroundColor: '#FFFFFF',
    marginTop: spacing.md,
  },
  emptyTitle: {
    ...typography.subtitle1,
    color: colors.textPrimary,
    marginTop: spacing.sm,
    fontWeight: '700',
  },
  emptySub: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 4,
  },
  stayCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.lg,
    marginBottom: spacing.md,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    ...shadows.sm,
  },
  stayTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    paddingBottom: spacing.sm,
  },
  stayIdentity: {
    flex: 1,
    marginRight: spacing.sm,
  },
  guestTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  guestPhoneText: {
    fontSize: 12,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  badgesCol: {
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
  },
  guestName: {
    ...typography.subtitle1,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  stayMeta: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  stayDates: {
    ...typography.caption,
    color: colors.primaryNavy,
    fontWeight: '600',
    marginTop: 2,
  },
  roomTagRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  roomBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  stayBottom: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: spacing.sm,
  },
  folioAmount: {
    ...typography.subtitle2,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  advancePaidText: {
    ...typography.caption,
    color: '#059669',
    fontWeight: '600',
  },
  actionButtonGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  reassignBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: borderRadius.sm,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
  },
  reassignBtnText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1E40AF',
  },
  filterPillsScroll: {
    flexDirection: 'row',
    marginVertical: spacing.xs,
  },
  statusPill: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: borderRadius.full,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginRight: spacing.xs,
  },
  statusPillActive: {
    backgroundColor: colors.primaryNavy,
    borderColor: colors.primaryNavy,
  },
  statusPillText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
    fontWeight: '600',
  },
  statusPillTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  roomCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.lg,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    ...shadows.sm,
  },
  roomTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  roomBadge: {
    width: 52,
    height: 52,
    borderRadius: borderRadius.md,
    backgroundColor: colors.primaryTint,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  roomNum: {
    ...typography.subtitle1,
    color: colors.primaryNavy,
    fontWeight: '800',
  },
  roomDetails: {
    flex: 1,
  },
  roomTitleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  roomCat: {
    ...typography.subtitle2,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  roomPrice: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  inHouseGuest: {
    ...typography.captionMedium,
    color: colors.primaryNavy,
    fontWeight: '700',
    marginTop: 2,
  },
  roomActionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: spacing.sm,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
  },
  markCleanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ECFDF5',
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  markCleanText: {
    ...typography.captionMedium,
    color: '#047857',
    marginLeft: 4,
    fontWeight: '700',
  },
  markMaintBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  markMaintText: {
    ...typography.captionMedium,
    color: '#DC2626',
    marginLeft: 4,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: spacing.md,
  },
  modalCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: borderRadius.lg,
    padding: spacing.lg,
    width: '100%',
    maxHeight: '90%',
    ...shadows.lg,
  },
  // Fixed height (not only maxHeight) so the form's ScrollView knows its size on the first
  // layout. With only maxHeight, Android could not scroll to the bottom until a re-render.
  reservedText: { ...typography.caption, color: colors.goldDark, fontWeight: '700', marginTop: 2 },
  multiRoomRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm, flexWrap: 'wrap' },
  multiRoomText: { ...typography.caption, color: colors.textSecondary, flex: 1, minWidth: 150 },
  autoPickBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.infoBorder,
    backgroundColor: colors.infoLight,
  },
  autoPickText: { ...typography.captionMedium, color: colors.accentBlue },
  nextBookingText: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  roomSummaryRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.xs },
  roomSummaryPill: {
    flex: 1,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    paddingVertical: spacing.sm,
    alignItems: 'center',
  },
  roomSummaryNum: { ...typography.h3 },
  roomSummaryLabel: { ...typography.captionMedium, color: colors.textSecondary },
  roomBoardHint: { ...typography.caption, color: colors.textSecondary, marginBottom: spacing.sm },
  roomTileGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  roomTile: {
    width: '23.5%',
    paddingVertical: spacing.md,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    alignItems: 'center',
  },
  roomTileFree: { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' },
  roomTileTaken: { backgroundColor: '#FEF2F2', borderColor: '#FECACA' },
  roomTileNum: { ...typography.h4 },
  roomTileNumFree: { color: '#047857' },
  roomTileNumTaken: { color: '#B91C1C' },
  roomTileState: { fontSize: 10, fontWeight: '600', marginTop: 2 },
  floorHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    paddingBottom: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  floorHeaderText: { ...typography.bodySemiBold, color: colors.primaryNavy },
  floorHeaderCount: { ...typography.caption, color: colors.textSecondary },
  hotelBoardTitle: { ...typography.bodySemiBold, color: colors.primaryNavy, marginTop: spacing.sm, marginBottom: spacing.xs },
  // Fixed height: in the APK a horizontal ScrollView above a flex list otherwise gets squeezed.
  hotelChipScroll: { flexGrow: 0, flexShrink: 0, minHeight: 52 },
  hotelChipRow: { gap: spacing.xs, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, alignItems: 'center' },
  hotelChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  hotelChipActive: { backgroundColor: colors.primaryNavy, borderColor: colors.primaryNavy },
  hotelChipText: { ...typography.captionMedium, color: colors.textPrimary },
  hotelChipTextActive: { color: colors.textInverse },
  walkInOverlay: { justifyContent: 'flex-start' },
  walkInScroll: { flex: 1 },
  walkInScrollContent: { paddingBottom: spacing.xl },
  modalScroll: { flexGrow: 0, flexShrink: 1 },
  idTypeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.md },
  idTypeChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSubtle,
  },
  idTypeChipActive: { backgroundColor: colors.primaryNavy, borderColor: colors.primaryNavy },
  idTypeText: { ...typography.captionMedium, color: colors.textSecondary },
  idTypeTextActive: { color: colors.textInverse },
  idDocsBox: {
    borderWidth: 1,
    borderColor: colors.border,
    borderStyle: 'dashed',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
    backgroundColor: colors.background,
  },
  idDocsHint: { ...typography.caption, color: colors.textSecondary, marginBottom: spacing.sm },
  idDocsPendingNote: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginTop: spacing.sm,
    padding: spacing.sm,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.infoLight,
  },
  idDocsPendingText: { ...typography.caption, color: colors.info, flex: 1 },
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
  modalSub: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: 2,
  },
  formSectionLabel: {
    ...typography.subtitle2,
    color: colors.textPrimary,
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
    fontWeight: '700',
  },
  roomSelectContainer: {
    marginVertical: spacing.xs,
    padding: spacing.sm,
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  roomSelectHeader: {
    marginBottom: 6,
  },
  roomSelectHint: {
    fontSize: 11,
    color: colors.textSecondary,
  },
  noRoomsNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    padding: 10,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  noRoomsText: {
    fontSize: 12,
    color: '#DC2626',
    fontWeight: '600',
    flex: 1,
  },
  roomPickScroll: {
    flexDirection: 'row',
    marginVertical: 6,
  },
  roomPickChip: {
    padding: 8,
    borderRadius: borderRadius.md,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    marginRight: 8,
    alignItems: 'center',
    minWidth: 84,
  },
  roomPickChipActive: {
    backgroundColor: colors.primaryTint,
    borderColor: colors.primaryNavy,
    borderWidth: 2,
  },
  roomPickNum: {
    fontSize: 13,
    color: colors.textPrimary,
    fontWeight: '800',
  },
  roomPickNumActive: {
    color: colors.primaryNavy,
  },
  roomPickCat: {
    fontSize: 10,
    color: colors.textSecondary,
    marginTop: 1,
  },
  roomPickRate: {
    fontSize: 10,
    color: '#059669',
    fontWeight: '700',
    marginTop: 2,
  },
  selectedRoomBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#ECFDF5',
    padding: 8,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#A7F3D0',
    marginTop: 6,
  },
  selectedRoomText: {
    fontSize: 12,
    color: '#065F46',
  },
  selectedRoomSub: {
    fontSize: 11,
    color: '#047857',
    marginTop: 1,
  },
  unselectedRoomBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FFFBEB',
    padding: 8,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: '#FDE68A',
    marginTop: 6,
  },
  unselectedRoomText: {
    fontSize: 12,
    color: '#92400E',
    fontWeight: '600',
  },
  payStatusRow: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginBottom: spacing.sm,
  },
  payStatusBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: borderRadius.sm,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  payStatusBtnActive: {
    backgroundColor: '#059669',
    borderColor: '#059669',
  },
  payStatusText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  payStatusTextActive: {
    color: '#FFFFFF',
  },
  reassignGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginVertical: 10,
  },
  reassignRoomCard: {
    width: '48%',
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    padding: 10,
  },
  reassignRoomCardSelected: {
    backgroundColor: colors.primaryTint,
    borderColor: colors.primaryNavy,
    borderWidth: 2,
  },
  reassignRoomNum: {
    fontSize: 14,
    fontWeight: '800',
    color: colors.textPrimary,
  },
  reassignRoomNumSelected: {
    color: colors.primaryNavy,
  },
  reassignRoomCat: {
    fontSize: 11,
    color: colors.textSecondary,
    marginTop: 2,
  },
  reassignRoomRate: {
    fontSize: 11,
    color: '#059669',
    fontWeight: '600',
    marginTop: 4,
  },
  halfRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  halfInput: {
    flex: 1,
  },
  extraItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 3,
  },
  extraItemName: {
    ...typography.captionMedium,
    color: colors.textSecondary,
  },
  extraItemAmt: {
    ...typography.captionMedium,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  addExtraRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: spacing.xs,
  },
  billBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginVertical: spacing.md,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  billRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  billLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  billVal: {
    ...typography.captionMedium,
    color: colors.textPrimary,
  },
  finalBalanceRow: {
    borderTopWidth: 1,
    borderTopColor: '#CBD5E1',
    paddingTop: spacing.xs,
    marginTop: spacing.xs,
  },
  finalBalanceLabel: {
    ...typography.subtitle2,
    color: colors.textPrimary,
    fontWeight: '800',
  },
  finalBalanceVal: {
    ...typography.subtitle1,
    color: '#DC2626',
    fontWeight: '800',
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
  exportHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.primaryTint,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  exportHeaderBtnText: {
    ...typography.captionMedium,
    color: colors.primaryNavy,
    fontWeight: '700',
    fontSize: 11,
  },
});

export default CheckInRoomsScreen;
