/**
 * ResortOS - Hotel Domain Service
 * Powered by TiDB Cloud MySQL database via ApiClient.
 * No mock data, no static arrays, no dummy fallbacks.
 */

import { apiClient } from './apiClient';
import {
  HotelSummary,
  Room,
  Booking,
  StaffMember,
  BillingFolio,
  ExpenseRecord,
  DashboardKPIs,
  DailySummaryData,
  AttendanceSummary,
  AdvanceBookingSummary,
  BillingSummary,
  DailyExpensesSummary,
  OperationalModule,
  RoomStatus,
  HousekeepingStatus,
  AttendanceStatus,
  ChargeCategory,
  BanquetEvent,
  DiningOrder,
  DiningOrderItem,
  HousekeepingTicket,
  GuestKYC,
  SpaTreatment,
  SpaBooking,
  ExcursionPackage,
  ConciergeBooking,
  ShiftHandover,
} from '../types/hotel';
import {
  formatCurrency,
  formatCurrencyDetailed,
} from '../utils/formatters';

export class HotelService {
  // ------------------------------------------------------------
  // DATE UTILITY
  // ------------------------------------------------------------
  public getTodayDateString(): string {
    try {
      const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      return formatter.format(new Date());
    } catch {
      return new Date().toISOString().split('T')[0];
    }
  }

  // ------------------------------------------------------------
  // API INTEGRATIONS (READ & WRITE FROM DATABASE)
  // ------------------------------------------------------------
  public async fetchHotels(): Promise<HotelSummary[]> {
    return apiClient.getHotels();
  }

  public async fetchRooms(hotelId?: string): Promise<Room[]> {
    return apiClient.getRooms(hotelId);
  }

  public async fetchBookings(hotelId?: string): Promise<Booking[]> {
    return apiClient.getBookings(hotelId);
  }

  public async fetchStaff(hotelId?: string): Promise<StaffMember[]> {
    return apiClient.getStaff(hotelId);
  }

  public async fetchFolios(hotelId?: string): Promise<BillingFolio[]> {
    return apiClient.getFolios(hotelId);
  }

  public async fetchExpenses(hotelId?: string): Promise<ExpenseRecord[]> {
    return apiClient.getExpenses(hotelId);
  }

  public async fetchBanquets(hotelId?: string): Promise<BanquetEvent[]> {
    return apiClient.getBanquets(hotelId);
  }

  public async fetchDiningOrders(hotelId?: string): Promise<DiningOrder[]> {
    return apiClient.getDiningOrders(hotelId);
  }

  public async fetchHousekeepingTickets(hotelId?: string): Promise<HousekeepingTicket[]> {
    return apiClient.getHousekeepingTickets(hotelId);
  }

  public async fetchSpaTreatments(): Promise<SpaTreatment[]> {
    return apiClient.getSpaTreatments();
  }

  public async fetchSpaBookings(hotelId?: string): Promise<SpaBooking[]> {
    return apiClient.getSpaBookings(hotelId);
  }

  public async fetchExcursions(): Promise<ExcursionPackage[]> {
    return apiClient.getExcursions();
  }

  public async fetchConciergeBookings(hotelId?: string): Promise<ConciergeBooking[]> {
    return apiClient.getConciergeBookings(hotelId);
  }

  public async fetchShiftHandovers(hotelId?: string): Promise<ShiftHandover[]> {
    return apiClient.getShiftHandovers(hotelId);
  }

  /** 'YYYY-MM-DD' plus n days. */
  public addDays(date: string, n: number): string {
    return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  }

  /**
   * The days [from, to) a booking keeps its rooms. The SAME rule as the server
   * (api/src/server/mobile/roomAllocationRoutes.ts), so the app never offers a room the server refuses:
   *  - advance / event booking (confirmed, pending): its dates;
   *  - checked-in guest: until they are checked out, so the stay always covers today. A guest whose
   *    check-out date has come is still in the room until someone presses Check-Out.
   * Checked-out and cancelled bookings hold nothing.
   */
  public heldRange(b: Booking, today?: string): [string, string] | null {
    if (b.status === 'confirmed' || b.status === 'pending') return [b.checkInDate, b.checkOutDate];
    if (b.status !== 'checked_in') return null;
    const t = today || this.getTodayDateString();
    const tomorrow = this.addDays(t, 1);
    return [b.checkInDate < t ? b.checkInDate : t, b.checkOutDate > tomorrow ? b.checkOutDate : tomorrow];
  }

  /** Room ids a booking holds (group bookings: several; single bookings: its room). */
  public roomsOf(b: Booking): string[] {
    return b.roomIds && b.roomIds.length ? b.roomIds : b.roomId ? [b.roomId] : [];
  }

  // ------------------------------------------------------------
  // ROOM AVAILABILITY ENGINE (COMPUTED ON REAL DATABASE RECORDS)
  // ------------------------------------------------------------
  public isRoomAvailable(
    roomId: string,
    checkInDate: string,
    checkOutDate: string,
    rooms: Room[],
    bookings: Booking[],
    excludeBookingId?: string
  ): boolean {
    const room = rooms.find((r) => r.id === roomId || r.roomNumber === roomId);
    if (!room) return false;

    // Availability comes only from bookings (no cleaning / maintenance state), see heldRange().
    const today = this.getTodayDateString();
    const conflicting = bookings.filter((b) => {
      if (excludeBookingId && b.id === excludeBookingId) return false;
      if (b.hotelId && b.hotelId !== room.hotelId) return false;
      // A booking holds its single room or, for group / event bookings, every room in roomIds.
      const holds =
        b.roomId === room.id || (!!b.roomNumber && b.roomNumber === room.roomNumber) || (b.roomIds || []).includes(room.id);
      if (!holds) return false;
      const range = this.heldRange(b, today);
      return !!range && checkInDate < range[1] && checkOutDate > range[0];
    });

    return conflicting.length === 0;
  }

  /**
   * Rooms held on `date` (default today) by bookings that have not checked in yet
   * (advance and event bookings). `unassigned` counts rooms of such bookings whose rooms
   * have not been chosen yet (older bookings that only stored a number).
   */
  public getReservations(rooms: Room[], bookings: Booking[], date?: string) {
    const day = date || this.getTodayDateString();
    const hotelIds = new Set(rooms.map((r) => r.hotelId));
    const roomIds = new Set(rooms.map((r) => r.id));
    const byRoom = new Map<string, Booking>();
    const unassignedBookings: Booking[] = [];
    let unassigned = 0;
    for (const b of bookings) {
      if (b.status !== 'confirmed' && b.status !== 'pending') continue;
      if (!hotelIds.has(b.hotelId)) continue;
      if (!(b.checkInDate <= day && day < b.checkOutDate)) continue;
      const held = (b.roomIds && b.roomIds.length ? b.roomIds : b.roomId ? [b.roomId] : []).filter((id) => roomIds.has(id));
      if (held.length) {
        held.forEach((id) => {
          if (!byRoom.has(id)) byRoom.set(id, b);
        });
      } else {
        unassigned += b.totalRooms || b.allocatedRooms || 1;
        unassignedBookings.push(b);
      }
    }
    return { byRoom, unassigned, unassignedBookings };
  }

  /** The next booking (checking in after `date`) for each room, for the room grid. */
  public getUpcomingByRoom(rooms: Room[], bookings: Booking[], date?: string) {
    const day = date || this.getTodayDateString();
    const roomIds = new Set(rooms.map((r) => r.id));
    const next = new Map<string, Booking>();
    for (const b of bookings) {
      if (b.status !== 'confirmed' && b.status !== 'pending') continue;
      if (b.checkInDate <= day) continue;
      const held = b.roomIds && b.roomIds.length ? b.roomIds : b.roomId ? [b.roomId] : [];
      for (const id of held) {
        if (!roomIds.has(id)) continue;
        const cur = next.get(id);
        if (!cur || b.checkInDate < cur.checkInDate) next.set(id, b);
      }
    }
    return next;
  }

  /**
   * Who holds each room today (`date`, default today): a checked-in guest ('occupied', until they are
   * checked out) or an advance / event booking covering today ('booked'). Rooms not in the map are
   * available. Same rule as heldRange() and the server.
   */
  public getRoomStates(rooms: Room[], bookings: Booking[], date?: string) {
    const day = date || this.getTodayDateString();
    const roomIds = new Set(rooms.map((r) => r.id));
    const states = new Map<string, { state: 'occupied' | 'booked'; booking: Booking }>();
    for (const b of bookings) {
      const range = this.heldRange(b, day);
      if (!range || !(range[0] <= day && day < range[1])) continue;
      const held = this.roomsOf(b);
      const state = b.status === 'checked_in' ? 'occupied' : 'booked';
      for (const id of held) {
        if (!roomIds.has(id)) continue;
        const cur = states.get(id);
        if (!cur || (cur.state === 'booked' && state === 'occupied')) states.set(id, { state, booking: b });
      }
    }
    return states;
  }

  /**
   * The front desk, counted ONE way on every screen: the dashboard tiles show exactly the numbers on
   * the Check-In and Check-Out tabs, and each booking is in only one list.
   *  Check-In tab  = arrivals (advance / event bookings due today, or late, not checked in yet)
   *                + guests in house staying on (check-out date after today).
   *  Check-Out tab = guests in house whose check-out date has come (due to check out)
   *                + guests who checked out today. Earlier check-outs are listed below, not counted.
   * Checking a guest out sets the check-out date to the day they really left.
   */
  /**
   * Where one booking stands at the front desk on `today`: arrivals / inHouse (Check-In tab),
   * dueOut / leftToday / earlierOut (Check-Out tab), 'advance' = not due yet, or its dates passed
   * without check-in (Advance Booking only), 'closed' = cancelled.
   */
  public deskPlace(
    b: Booking,
    today: string
  ): 'arrivals' | 'inHouse' | 'dueOut' | 'leftToday' | 'earlierOut' | 'advance' | 'closed' {
    if (b.status === 'checked_in') return b.checkOutDate > today ? 'inHouse' : 'dueOut';
    if (b.status === 'confirmed' || b.status === 'pending')
      return b.checkInDate <= today && today < b.checkOutDate ? 'arrivals' : 'advance';
    if (b.status === 'checked_out') return b.checkOutDate === today ? 'leftToday' : 'earlierOut';
    return 'closed';
  }

  public getFrontDesk(bookings: Booking[], date?: string) {
    const today = date || this.getTodayDateString();
    const arrivals: Booking[] = [];
    const inHouse: Booking[] = [];
    const dueOut: Booking[] = [];
    const leftToday: Booking[] = [];
    const earlierOut: Booking[] = [];
    const lists = { arrivals, inHouse, dueOut, leftToday, earlierOut };
    for (const b of bookings) {
      const place = this.deskPlace(b, today);
      if (place !== 'advance' && place !== 'closed') lists[place].push(b);
    }
    return {
      arrivals,
      inHouse,
      dueOut,
      leftToday,
      earlierOut,
      checkIns: arrivals.length + inHouse.length,
      checkOuts: dueOut.length + leftToday.length,
    };
  }

  /**
   * Money, the same on every screen. Collections = money received: what was paid on bills (advance
   * at check-in, the rest at check-out) + advances of bookings not checked in yet. Pending = what
   * guests in house still owe on their open bills. Amounts are GST-inclusive (as entered).
   */
  public getMoneySummary(bookings: Booking[], allFolios: BillingFolio[]) {
    // A cancelled booking's bill is neither received nor owed (the server leaves these out too).
    const cancelled = new Set(bookings.filter((b) => b.status === 'cancelled').map((b) => b.id));
    const folios = allFolios.filter((f) => !f.bookingId || !cancelled.has(f.bookingId));
    const billed = new Set(folios.map((f) => f.bookingId).filter(Boolean) as string[]);
    const fromBills = folios.reduce((s, f) => s + (f.paidAmount || 0), 0);
    const advances = bookings
      .filter((b) => (b.status === 'confirmed' || b.status === 'pending') && !billed.has(b.id))
      .reduce((s, b) => s + (b.depositPaid || 0), 0);
    const pending = folios.filter((f) => f.status === 'open').reduce((s, f) => s + (f.balanceDue || 0), 0);
    return { collections: Math.round(fromBills + advances), pending: Math.round(pending) };
  }

  /** Room counts for today: occupied by guests, booked by advance / event bookings, available. */
  public getRoomCountsToday(rooms: Room[], bookings: Booking[], date?: string) {
    const res = this.getReservations(rooms, bookings, date);
    const states = this.getRoomStates(rooms, bookings, date);
    const totalRooms = rooms.length;
    let occupiedRooms = 0;
    let bookedRooms = 0;
    states.forEach((s) => (s.state === 'occupied' ? occupiedRooms++ : bookedRooms++));
    const reservedRooms = Math.min(totalRooms - occupiedRooms, bookedRooms + res.unassigned);
    const availableRooms = Math.max(0, totalRooms - occupiedRooms - reservedRooms);
    return {
      totalRooms,
      occupiedRooms,
      cleaningRooms: 0,
      maintenanceRooms: 0,
      reservedRooms,
      reservedNotChosen: res.unassigned,
      availableRooms,
      reservations: res,
      states,
    };
  }

  public getAvailableRooms(
    hotelId: string,
    rooms: Room[],
    bookings: Booking[],
    checkInDate?: string,
    checkOutDate?: string,
    excludeBookingId?: string
  ): Room[] {
    const targetRooms = hotelId && hotelId !== 'all' ? rooms.filter((r) => r.hotelId === hotelId) : rooms;
    if (!checkInDate || !checkOutDate) {
      const states = this.getRoomStates(targetRooms, bookings);
      return targetRooms.filter((r) => !states.has(r.id));
    }
    return targetRooms.filter((r) => this.isRoomAvailable(r.id, checkInDate, checkOutDate, targetRooms, bookings, excludeBookingId));
  }

  // ------------------------------------------------------------
  // DYNAMIC COMPUTED KPIS ENGINE (REAL SQL/RECORDS DATA ONLY)
  // ------------------------------------------------------------
  public calculateHotelKPIs(
    hotelId: string,
    rooms: Room[],
    bookings: Booking[]
  ): DashboardKPIs {
    const targetRooms = hotelId && hotelId !== 'all' ? rooms.filter((r) => r.hotelId === hotelId) : rooms;
    const targetBookings = hotelId && hotelId !== 'all' ? bookings.filter((b) => b.hotelId === hotelId) : bookings;

    const { totalRooms, occupiedRooms, cleaningRooms, maintenanceRooms, reservedRooms, availableRooms } =
      this.getRoomCountsToday(targetRooms, targetBookings);

    const occupancyPercentage = totalRooms > 0 ? Math.round((occupiedRooms / totalRooms) * 100) : 0;
    const today = this.getTodayDateString();

    const desk = this.getFrontDesk(targetBookings, today);
    const todayCheckIns = desk.checkIns;
    const todayCheckOuts = desk.checkOuts;

    const todayBookings = targetBookings.filter(
      (b) => (b.createdAt === today || b.checkInDate === today) && b.status !== 'cancelled'
    ).length;

    return {
      totalRooms,
      availableRooms,
      occupiedRooms,
      cleaningRooms,
      maintenanceRooms,
      todayCheckIns,
      todayCheckOuts,
      todayBookings,
      occupancyPercentage,
      reservedRooms,
    };
  }

  public calculateDailySummary(
    hotelId: string,
    rooms: Room[],
    folios: BillingFolio[],
    expenses: ExpenseRecord[]
  ): DailySummaryData {
    const targetRooms = hotelId && hotelId !== 'all' ? rooms.filter((r) => r.hotelId === hotelId) : rooms;
    const targetFolios = hotelId && hotelId !== 'all' ? folios.filter((f) => f.hotelId === hotelId) : folios;
    const targetExpenses = hotelId && hotelId !== 'all' ? expenses.filter((e) => e.hotelId === hotelId) : expenses;

    const occupiedRooms = targetRooms.filter((r) => r.status === 'occupied').length;
    const totalRooms = targetRooms.length;

    const roomRevenue = targetRooms
      .filter((r) => r.status === 'occupied')
      .reduce((sum, r) => sum + r.ratePerNight, 0);

    const settledRevenue = targetFolios
      .filter((f) => f.status === 'settled')
      .reduce((sum, f) => sum + f.totalAmount, 0);

    const grossRevenueRaw = roomRevenue + settledRevenue;
    const adrRaw = occupiedRooms > 0 ? grossRevenueRaw / occupiedRooms : 0;
    const revParRaw = totalRooms > 0 ? grossRevenueRaw / totalRooms : 0;
    const rawExpenses = targetExpenses.reduce((sum, e) => sum + e.amount, 0);
    const rawNetIncome = Math.max(0, grossRevenueRaw - rawExpenses);

    const occupancyRatePercent =
      totalRooms > 0 ? ((occupiedRooms / totalRooms) * 100).toFixed(1) + '%' : '0.0%';

    return {
      grossRevenue: formatCurrency(grossRevenueRaw),
      revPar: formatCurrencyDetailed(revParRaw),
      adr: formatCurrencyDetailed(adrRaw),
      netOperatingIncome: formatCurrency(rawNetIncome),
      occupancyRate: occupancyRatePercent,
      rawGrossRevenue: grossRevenueRaw,
      rawNetIncome,
      rawExpenses,
    };
  }

  // ------------------------------------------------------------
  // SUMMARIES
  // ------------------------------------------------------------
  public getAttendanceSummary(staffList: StaffMember[]): AttendanceSummary {
    const totalStaff = staffList.length;
    const presentStaff = staffList.filter((s) => s.status === 'present' || s.status === 'late').length;
    const onLeaveStaff = staffList.filter((s) => s.status === 'on_leave').length;
    const absentStaff = staffList.filter((s) => s.status === 'absent').length;

    return {
      totalStaff,
      presentStaff,
      onLeaveStaff,
      absentStaff,
      shift: 'Active Morning & Afternoon Shift',
    };
  }

  public getBillingSummary(folios: BillingFolio[]): BillingSummary {
    const pendingInvoices = folios.filter((f) => f.status === 'open').length;

    const settledTotal = folios
      .filter((f) => f.status === 'settled')
      .reduce((sum, f) => sum + f.paidAmount, 0);

    const outstandingTotal = folios
      .filter((f) => f.status === 'open')
      .reduce((sum, f) => sum + f.balanceDue, 0);

    return {
      pendingInvoices,
      todaySettlements: formatCurrency(settledTotal),
      outstandingBalance: formatCurrency(outstandingTotal),
    };
  }

  public getExpensesSummary(expenses: ExpenseRecord[]): DailyExpensesSummary {
    const todayTotal = expenses.reduce((sum, e) => sum + e.amount, 0);

    const categoryMap: { [cat: string]: number } = {};
    expenses.forEach((e) => {
      categoryMap[e.category] = (categoryMap[e.category] || 0) + e.amount;
    });

    const categories = Object.keys(categoryMap).map((name) => ({
      name,
      amount: formatCurrency(categoryMap[name]),
    }));

    return {
      todayTotal: formatCurrency(todayTotal),
      categories,
    };
  }

  public getAdvanceBookingSummary(bookings: Booking[]): AdvanceBookingSummary {
    const upcoming = bookings.filter((b) => b.status === 'confirmed');
    const upcomingCount = upcoming.length;
    const confirmedRevenue = upcoming.reduce((sum, b) => sum + b.totalAmount, 0);

    return {
      upcomingCount,
      confirmedRevenue: formatCurrency(confirmedRevenue),
      next7DaysArrivals: upcomingCount,
    };
  }

  // ------------------------------------------------------------
  // DYNAMIC OPERATIONAL MODULES
  // ------------------------------------------------------------
  public getOperationalModules(
    staffSummary: AttendanceSummary,
    advanceSummary: AdvanceBookingSummary,
    arrivalsCount: number,
    billingSummary: BillingSummary,
    expensesSummary: DailyExpensesSummary
  ): OperationalModule[] {
    return [
      {
        id: 'mod-attendance',
        title: 'Staff Daily Attendance',
        subtitle: `${staffSummary.presentStaff} of ${staffSummary.totalStaff} staff active on duty`,
        icon: 'users',
        badge: `${staffSummary.presentStaff}/${staffSummary.totalStaff} Active`,
        badgeColor: 'success',
      },
      {
        id: 'mod-advance-booking',
        title: 'Advance Booking',
        subtitle: `${advanceSummary.upcomingCount} reservations in advance pipeline`,
        icon: 'calendar',
        badge: `${advanceSummary.upcomingCount} Pending`,
        badgeColor: 'info',
      },
      {
        id: 'mod-checkin-rooms',
        title: 'Check-in / Check-out',
        subtitle: `${arrivalsCount} guest arrivals scheduled today`,
        icon: 'key',
        badge: `${arrivalsCount} Ready`,
        badgeColor: 'warning',
      },
      {
        id: 'mod-billing',
        title: 'Billing & Folios',
        subtitle: `${billingSummary.todaySettlements} settled, ${billingSummary.pendingInvoices} folios pending`,
        icon: 'receipt',
        badge: billingSummary.todaySettlements,
        badgeColor: 'info',
      },
      {
        id: 'mod-daily-expenses',
        title: 'Other Expenses',
        subtitle: `${expensesSummary.todayTotal} operational disbursements logged`,
        icon: 'dollar-sign',
        badge: expensesSummary.todayTotal,
        badgeColor: 'warning',
      },
      {
        id: 'mod-cloud-sync',
        title: 'TiDB Cloud Sync Manager',
        subtitle: 'MySQL distributed cloud tables audit',
        icon: 'refresh-cw',
        badge: 'AWS Tokyo',
        badgeColor: 'success',
      },
      {
        id: 'mod-daily-summary',
        title: 'Daily Summary Reports',
        subtitle: 'Executive revenue, collections, and net profit audit',
        icon: 'trending-up',
        badge: 'Admin Only',
        badgeColor: 'primary',
        adminOnly: true,
      },
    ];
  }
}

export const hotelService = new HotelService();
