import { useCallback } from 'react';
import { Booking } from '../types/hotel';
import { hotelService } from '../services/hotelService';
import { useHotel } from './useHotel';
import { useNavigation } from './useNavigation';

/**
 * Open one booking where it is worked on, already found (used by the dashboard calendar):
 *  - arriving today / in house           -> Check-In & Check-Out, Check-In tab
 *  - due to check out / checked out      -> Check-In & Check-Out, Check-Out tab
 *  - not due yet, events, dates passed   -> Advance Booking (Room Bookings or Event Bookings tab)
 * The screen opens with the guest's name in the search box and only this booking shown.
 * Which list a booking is in follows hotelService.deskPlace, the rule behind the front-desk lists.
 */
export function useOpenBooking() {
  const { navigate } = useNavigation();
  const { todayStr, selectedHotel, switchHotel } = useHotel();

  return useCallback(
    (b: Booking) => {
      const place = hotelService.deskPlace(b, todayStr);
      const focusLabel = b.eventName || b.guestName || b.bookingReference || 'Booking';
      // Work in the booking's own hotel (Advance Booking shows the hotel in use). An admin's hotel
      // view (All Hotels / one hotel) is not changed by this.
      if (b.hotelId && b.hotelId !== selectedHotel.id) switchHotel(b.hotelId);
      if (place === 'advance') {
        const isEvent = b.bookingType === 'event' || Boolean(b.eventName);
        navigate('advance-booking', { bookingId: b.id, focusLabel, initialTab: isEvent ? 'event' : 'normal' });
        return;
      }
      const tab = place === 'arrivals' || place === 'inHouse' ? 'arrivals' : 'checkouts';
      navigate('checkin-rooms', { bookingId: b.id, focusLabel, initialTab: tab });
    },
    [navigate, todayStr, selectedHotel.id, switchHotel]
  );
}
