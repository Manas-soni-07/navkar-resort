/**
 * ResortOS - Formatting Utilities (Indian App Edition)
 * Standardized for Indian Rupee (₹), en-IN numeral system (Lakhs & Crores), and Indian hospitality.
 */

/**
 * Format raw numbers as Indian Rupee currency strings
 * e.g., 38650 -> "₹38,650", 185000 -> "₹1,85,000"
 */
export const formatCurrency = (amount: number): string => {
  if (isNaN(amount)) return '₹0';
  return '₹' + Math.round(amount).toLocaleString('en-IN');
};

/**
 * Format currency with 2 decimal places (for ADR, RevPAR)
 * e.g., 4350.5 -> "₹4,350.50"
 */
export const formatCurrencyDetailed = (amount: number): string => {
  if (isNaN(amount)) return '₹0.00';
  return (
    '₹' +
    amount.toLocaleString('en-IN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
};

/**
 * Format percentages
 * e.g., 65 -> "65%"
 */
export const formatPercentage = (percent: number): string => {
  if (isNaN(percent)) return '0%';
  return `${Math.round(percent)}%`;
};

/**
 * Format compact numbers in Indian system (Lakhs / Crores / Thousands)
 * e.g., 185000 -> "₹1.9 L", 12500000 -> "₹1.25 Cr"
 */
export const formatCompactCurrency = (amount: number): string => {
  if (isNaN(amount)) return '₹0';
  if (amount >= 10000000) {
    return `₹${(amount / 10000000).toFixed(2)} Cr`;
  }
  if (amount >= 100000) {
    return `₹${(amount / 100000).toFixed(1)} L`;
  }
  if (amount >= 1000) {
    return `₹${(amount / 1000).toFixed(1)}k`;
  }
  return formatCurrency(amount);
};

/**
 * Format simple date string (YYYY-MM-DD to readable Indian format)
 * e.g., 2026-11-16 -> "16 Nov 2026"
 */
export const formatDate = (dateStr: string): string => {
  try {
    const parts = dateStr.split('-');
    if (parts.length === 3) {
      const year = parts[0];
      const monthNames = [
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
        'Nov',
        'Dec',
      ];
      const monthIndex = parseInt(parts[1], 10) - 1;
      const day = parseInt(parts[2], 10);
      if (monthIndex >= 0 && monthIndex < 12) {
        return `${day} ${monthNames[monthIndex]} ${year}`;
      }
    }
    return dateStr;
  } catch {
    return dateStr;
  }
};

/** 0 -> 'Ground Floor', 1 -> 'First Floor', 2 -> 'Second Floor', n -> 'Floor n' */
export const floorLabel = (floor?: number | null): string => {
  const f = Number(floor ?? 1);
  return ['Ground Floor', 'First Floor', 'Second Floor', 'Third Floor', 'Fourth Floor'][f] || `Floor ${f}`;
};

/** '12:00' / '12:00 PM' / '14:00' -> '12:00 PM' / '2:00 PM' (hotel check-in/check-out times). */
export const formatClock = (t?: string | null, fallback = ''): string => {
  if (!t) return fallback;
  const m = String(t).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return String(t);
  let h = Number(m[1]);
  const min = m[2] || '00';
  const ap = m[3]?.toUpperCase();
  if (ap) return `${h}:${min} ${ap}`;
  const suffix = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${min} ${suffix}`;
};

type RoomHolder = { roomNumber?: string; roomNumbers?: string[]; totalRooms?: number; allocatedRooms?: number };

/** How many rooms a booking holds (chosen rooms, or the number booked if not chosen yet). */
export const bookingRoomCount = (b: RoomHolder): number =>
  Math.max(b.roomNumbers?.length || (b.roomNumber ? 1 : 0), b.totalRooms || b.allocatedRooms || 1);

/** 'Room 6' | '2 Rooms: 6, 7' | '60 Rooms (not chosen yet)' | 'Room not assigned' */
export const bookingRoomsLabel = (b: RoomHolder, max = 8): string => {
  const nums = b.roomNumbers && b.roomNumbers.length ? b.roomNumbers : b.roomNumber ? [b.roomNumber] : [];
  const count = bookingRoomCount(b);
  if (!nums.length) return count > 1 ? `${count} Rooms (not chosen yet)` : 'Room not assigned';
  const list = nums.length <= max ? nums.join(', ') : `${nums.slice(0, max).join(', ')} +${nums.length - max} more`;
  if (count === 1) return `Room ${list}`;
  return nums.length < count ? `${count} Rooms: ${list} (${count - nums.length} not chosen)` : `${count} Rooms: ${list}`;
};

/** Room label for a bill: 'Room 6' or 'Rooms 6, 7'. */
export const roomNoLabel = (n?: string | null): string =>
  !n || n === '-' ? 'Room -' : n.includes(',') ? `Rooms ${n}` : `Room ${n}`;
