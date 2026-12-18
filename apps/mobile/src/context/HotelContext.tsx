/**
 * ResortOS - Hotel State Context & Provider
 * Global reactive state container connected to TiDB Cloud MySQL database via REST API.
 * Strict multi-tenant isolation, real database records, zero mock data.
 */

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  ReactNode,
} from 'react';
import { Alert, AppState } from 'react-native';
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
  CurrentUser,
} from '../types/hotel';
import { hotelService } from '../services/hotelService';
import { apiClient } from '../services/apiClient';
import { sessionStore, adminViewStore } from '../services/sessionStore';

export interface HotelContextType {
  // Authentication & Session
  currentUser: CurrentUser | null;
  /** True while a saved session is being restored and checked with the server at startup. */
  isRestoringSession: boolean;
  setCurrentUser: (user: CurrentUser | null) => void;
  login: (email: string, password: string, role?: string) => Promise<{ success: boolean; user?: CurrentUser; error?: string }>;
  logout: () => void;
  /** Why the server ended the last session (e.g. a demo account that expired), to show at sign-in. */
  signOutNotice: string | null;
  clearSignOutNotice: () => void;

  // Active selection
  selectedHotelId: string;
  selectedHotel: HotelSummary;
  hotels: HotelSummary[];
  switchHotel: (hotelId: string) => void;
  /** Admin's hotel view: 'all' or one hotel. Every screen with a hotel choice opens on it, and it
   *  stays (also after the app is closed) until the admin picks another one, or logs out. */
  adminHotelView: string;
  setAdminHotelView: (hotelId: string) => void;

  // State loading & error handling
  isLoading: boolean;
  error: string | null;

  // Real-time computed analytics
  kpis: DashboardKPIs;
  dailySummary: DailySummaryData;
  operationalModules: OperationalModule[];

  // Reactive collections for active property
  rooms: Room[];
  /** Today's date (India, YYYY-MM-DD); changes by itself at midnight. */
  todayStr: string;
  /** Every hotel's data for admins (same as rooms / bookings / ... for managers). */
  allRooms: Room[];
  allBookings: Booking[];
  allFolios: BillingFolio[];
  allExpenses: ExpenseRecord[];
  availableRooms: Room[];
  bookings: Booking[];
  todayArrivals: Booking[];
  todayDepartures: Booking[];
  todayBookings: Booking[];
  advanceBookings: Booking[];
  staff: StaffMember[];
  folios: BillingFolio[];
  expenses: ExpenseRecord[];
  banquets: BanquetEvent[];
  diningOrders: DiningOrder[];
  housekeepingTickets: HousekeepingTicket[];
  menuCatalog: DiningOrderItem[];
  spaTreatments: SpaTreatment[];
  spaBookings: SpaBooking[];
  excursions: ExcursionPackage[];
  conciergeBookings: ConciergeBooking[];
  shiftHandovers: ShiftHandover[];

  // Summaries
  attendanceSummary: AttendanceSummary;
  billingSummary: BillingSummary;
  advanceBookingSummary: AdvanceBookingSummary;
  expensesSummary: DailyExpensesSummary;

  // Actions & Mutations
  /** ok=false comes with the server's reason (e.g. which room still has a guest). */
  checkInGuest: (bookingId: string, roomId: string, guestKyc?: GuestKYC) => Promise<{ ok: boolean; message?: string }>;
  checkOutGuest: (
    bookingId: string,
    settlement?: { extras?: { description: string; amount: number }[]; discount?: number; paymentMethod?: string }
  ) => Promise<{ ok: boolean; message?: string; bill?: { total: number; advance: number; collected: number; refund: number } }>;
  updateBooking: (bookingId: string, changes: Parameters<typeof apiClient.updateBooking>[1]) => Promise<{ ok: boolean; message?: string }>;
  setBookingRooms: (bookingId: string, roomIds: string[]) => Promise<{ ok: boolean; message?: string; roomNumbers?: string[] }>;
  reassignRoom: (bookingId: string, newRoomId: string) => Promise<{ success: boolean; message?: string }>;
  isRoomAvailable: (roomId: string, checkInDate: string, checkOutDate: string, excludeBookingId?: string) => boolean;
  getAvailableRoomsForDates: (checkInDate: string, checkOutDate: string, excludeBookingId?: string) => Room[];
  updateRoomStatus: (roomId: string, status: RoomStatus, housekeeping?: HousekeepingStatus) => Promise<void>;
  updateStaffAttendance: (staffId: string, status: AttendanceStatus, checkInTime?: string) => Promise<void>;
  createBooking: (bookingData: Omit<Booking, 'id' | 'bookingReference' | 'createdAt'>) => Promise<any>;
  cancelBooking: (bookingId: string) => Promise<void>;
  settleFolio: (folioId: string, paymentMethod: string) => Promise<void>;
  addFolioCharge: (folioId: string, item: { description: string; category: ChargeCategory; amount: number }) => Promise<void>;
  addStaffMember: (staffData: Omit<StaffMember, 'id' | 'employeeCode'>) => Promise<any>;
  recordExpense: (expenseData: Omit<ExpenseRecord, 'id' | 'date'>) => Promise<any>;
  createBanquet: (eventData: Omit<BanquetEvent, 'id'>) => Promise<any>;
  updateBanquetStatus: (eventId: string, status: BanquetEvent['status']) => Promise<void>;
  createDiningOrder: (orderData: Omit<DiningOrder, 'id' | 'orderNumber' | 'createdAt'>) => Promise<any>;
  updateDiningOrderStatus: (orderId: string, status: DiningOrder['status']) => Promise<void>;
  createHousekeepingTicket: (ticketData: Omit<HousekeepingTicket, 'id' | 'requestedTime'>) => Promise<any>;
  updateHousekeepingTicketStatus: (ticketId: string, status: HousekeepingTicket['status']) => Promise<void>;
  createSpaBooking: (bookingData: Omit<SpaBooking, 'id' | 'bookingRef' | 'gstAmount' | 'totalAmount'>) => Promise<any>;
  updateSpaBookingStatus: (bookingId: string, status: SpaBooking['status']) => Promise<void>;
  createConciergeBooking: (bookingData: Omit<ConciergeBooking, 'id' | 'bookingRef' | 'gstAmount' | 'totalAmount'>) => Promise<any>;
  updateConciergeBookingStatus: (bookingId: string, status: ConciergeBooking['status']) => Promise<void>;
  createShiftHandover: (handoverData: Omit<ShiftHandover, 'id' | 'timestamp'>) => Promise<any>;
  resetData: () => void;
  refresh: () => Promise<void>;
}

const HotelContext = createContext<HotelContextType | undefined>(undefined);

interface HotelProviderProps {
  children: ReactNode;
  initialHotelId?: string;
}

export const HotelProvider: React.FC<HotelProviderProps> = ({
  children,
  initialHotelId = 'h-villa',
}) => {
  const [selectedHotelId, setSelectedHotelId] = useState<string>(initialHotelId);
  const [adminHotelViewRaw, setAdminHotelViewRaw] = useState<string>('all');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Authentication State: nobody is signed in until the server says so.
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState<boolean>(true);

  // Database-backed Entity Collections
  const [hotels, setHotels] = useState<HotelSummary[]>([]);
  // Admins load every hotel at once (for the consolidated dashboard and "All Hotels" views).
  // rooms / bookings / folios / expenses below are that data for the hotel in use, as before.
  const [allRooms, setRooms] = useState<Room[]>([]);
  const [allBookings, setBookings] = useState<Booking[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [allFolios, setFolios] = useState<BillingFolio[]>([]);
  const [allExpenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const rooms = useMemo(
    () => (selectedHotelId === 'all' ? allRooms : allRooms.filter((r) => r.hotelId === selectedHotelId)),
    [allRooms, selectedHotelId]
  );
  const bookings = useMemo(
    () => (selectedHotelId === 'all' ? allBookings : allBookings.filter((b) => b.hotelId === selectedHotelId)),
    [allBookings, selectedHotelId]
  );
  const folios = useMemo(
    () => (selectedHotelId === 'all' ? allFolios : allFolios.filter((f) => f.hotelId === selectedHotelId)),
    [allFolios, selectedHotelId]
  );
  const expenses = useMemo(
    () => (selectedHotelId === 'all' ? allExpenses : allExpenses.filter((e) => e.hotelId === selectedHotelId)),
    [allExpenses, selectedHotelId]
  );
  const [banquets, setBanquets] = useState<BanquetEvent[]>([]);
  const [diningOrders, setDiningOrders] = useState<DiningOrder[]>([]);
  const [housekeepingTickets, setHousekeepingTickets] = useState<HousekeepingTicket[]>([]);
  const [spaTreatments, setSpaTreatments] = useState<SpaTreatment[]>([]);
  const [spaBookings, setSpaBookings] = useState<SpaBooking[]>([]);
  const [excursions, setExcursions] = useState<ExcursionPackage[]>([]);
  const [conciergeBookings, setConciergeBookings] = useState<ConciergeBooking[]>([]);
  const [shiftHandovers, setShiftHandovers] = useState<ShiftHandover[]>([]);

  // Shown once on the sign-in screen after the server ended the session (e.g. a demo that expired).
  const [signOutNotice, setSignOutNotice] = useState<string | null>(null);
  const clearSignOutNotice = useCallback(() => setSignOutNotice(null), []);

  // Sign out locally whenever the server rejects the session (expired / revoked / deactivated).
  const endSession = useCallback((notice: string | null = null) => {
    setSignOutNotice(notice);
    setCurrentUser(null);
    apiClient.setAuth(null, null);
    setSelectedHotelId(initialHotelId);
    setAdminHotelViewRaw('all');
    sessionStore.clear();
    adminViewStore.clear();
  }, [initialHotelId]);

  useEffect(() => {
    apiClient.onUnauthorized(endSession);
    return () => apiClient.onUnauthorized(null);
  }, [endSession]);

  // Restore a saved session at startup and confirm it with the server.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await sessionStore.load();
      if (saved) {
        apiClient.setAuth(saved.token, saved.user);
        try {
          const { user } = await apiClient.me();
          if (!cancelled && user) {
            const merged: CurrentUser = { ...saved.user, ...user };
            apiClient.setAuth(saved.token, merged);
            if (merged.role === 'MANAGER' && merged.hotelId) setSelectedHotelId(merged.hotelId);
            // An admin's hotel view from last time (kept until changed).
            if (merged.role === 'ADMIN') {
              const view = await adminViewStore.load();
              if (!cancelled && view) {
                setAdminHotelViewRaw(view);
                if (view !== 'all') setSelectedHotelId(view);
              }
            }
            if (!cancelled) setCurrentUser(merged);
          }
        } catch {
          // 401 already cleared the session via onUnauthorized; on a network error the
          // user simply signs in again once connectivity is back.
          if (!cancelled) apiClient.setAuth(null, null);
        }
      }
      if (!cancelled) setIsRestoringSession(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Main loader: pulls actual records from TiDB Cloud via backend API
  const loadDatabaseData = useCallback(async (hotelIdToFetch?: string) => {
    const targetHotelId = hotelIdToFetch || selectedHotelId;
    // Admins: every hotel (filtered per hotel above). Managers: their own hotel.
    const scope = apiClient.getCurrentUser()?.role === 'ADMIN' ? 'all' : targetHotelId;
    setIsLoading(true);
    setError(null);

    try {
      const results = await Promise.allSettled([
        hotelService.fetchHotels(),
        hotelService.fetchRooms(scope),
        hotelService.fetchBookings(scope),
        hotelService.fetchStaff(targetHotelId),
        hotelService.fetchFolios(scope),
        hotelService.fetchExpenses(scope),
      ]);

      if (results[0].status === 'fulfilled') setHotels(results[0].value);
      if (results[1].status === 'fulfilled') setRooms(results[1].value);
      if (results[2].status === 'fulfilled') setBookings(results[2].value);
      if (results[3].status === 'fulfilled') setStaff(results[3].value);
      if (results[4].status === 'fulfilled') setFolios(results[4].value);
      if (results[5].status === 'fulfilled') setExpenses(results[5].value);
    } catch (err: any) {
      console.error('Failed to load database data:', err);
      setError(err.message || 'Error connecting to database');
    } finally {
      setIsLoading(false);
    }
  }, [selectedHotelId]);

  // Load database records on startup: load hotel list initially, and property data when authenticated
  useEffect(() => {
    // Every endpoint requires a signed-in user, so nothing is fetched before login.
    if (currentUser) {
      loadDatabaseData(selectedHotelId);
    }
  }, [loadDatabaseData, selectedHotelId, currentUser]);

  const switchHotel = useCallback(
    (hotelId: string) => {
      if (currentUser?.role === 'MANAGER' && currentUser.hotelId && hotelId !== currentUser.hotelId) {
        console.warn('Unauthorized hotel switch attempt blocked for manager.');
        return;
      }
      setSelectedHotelId(hotelId);
    },
    [currentUser]
  );

  // The admin's hotel view (see adminHotelView in HotelContextType). Choosing one hotel also makes it
  // the hotel in use; choosing 'all' keeps the hotel in use as it is. A hotel that no longer exists
  // falls back to every hotel.
  const adminHotelView = useMemo(
    () =>
      adminHotelViewRaw === 'all' || !hotels.length || hotels.some((h) => h.id === adminHotelViewRaw)
        ? adminHotelViewRaw
        : 'all',
    [adminHotelViewRaw, hotels]
  );
  const setAdminHotelView = useCallback(
    (hotelId: string) => {
      if (hotelId !== 'all') switchHotel(hotelId);
      if (currentUser?.role !== 'ADMIN') return; // managers stay on their own hotel
      setAdminHotelViewRaw(hotelId);
      adminViewStore.save(hotelId);
    },
    [switchHotel, currentUser]
  );

  // Authentication against TiDB Cloud database
  const login = useCallback(
    async (
      email: string,
      password: string,
      requestedRole?: string
    ): Promise<{ success: boolean; user?: CurrentUser; error?: string }> => {
      try {
        const result = await apiClient.login(email, password, requestedRole);
        if (result.success && result.user) {
          apiClient.setAuth(result.token, result.user);
          await sessionStore.save({ token: result.token, user: result.user });
          // A fresh sign-in starts on every hotel.
          setAdminHotelViewRaw('all');
          adminViewStore.clear();
          setCurrentUser(result.user);
          if (result.user.role === 'MANAGER' && result.user.hotelId) {
            setSelectedHotelId(result.user.hotelId);
          }
          // Non-blocking background sync for property collections
          loadDatabaseData(result.user.hotelId || undefined).catch((e) =>
            console.warn('Initial data sync warning:', e)
          );
          return { success: true, user: result.user };
        }
        return { success: false, error: 'Authentication failed' };
      } catch (err: any) {
        return { success: false, error: err.message || 'Login failed: Could not connect to database' };
      }
    },
    [loadDatabaseData]
  );

  const logout = useCallback(() => {
    endSession(null);
  }, [endSession]);

  // The hotel in use must be one of this account's hotels (the default above is one business's
  // hotel; another organization's admin starts on their own first hotel).
  useEffect(() => {
    if (!currentUser || !hotels.length || selectedHotelId === 'all') return;
    if (!hotels.some((h) => h.id === selectedHotelId)) setSelectedHotelId(hotels[0].id);
  }, [currentUser, hotels, selectedHotelId]);

  // Active hotel object
  const selectedHotel = useMemo(() => {
    const found = hotels.find((h) => h.id === selectedHotelId);
    if (found) return found;
    return (
      hotels[0] || {
        id: selectedHotelId,
        // Placeholder until the hotel list has loaded (never another business's details).
        name: currentUser?.assignedHotel?.name || 'Hotel',
        code: currentUser?.assignedHotel?.code || '',
        location: '',
        starRating: 4,
        totalRooms: 0,
        contactPhone: '',
        managerName: '',
        currency: 'INR',
        tagline: '',
      }
    );
  }, [hotels, selectedHotelId, currentUser]);

  // Filtered operational subsets
  // Today's date (India). It moves on by itself if the app stays open past midnight.
  const [todayStr, setTodayStr] = useState(() => hotelService.getTodayDateString());

  // Keep the data fresh: reload when the app comes back to the screen and every minute while it is
  // open, so bookings made on another phone show up and the dashboard counts stay right.
  useEffect(() => {
    if (!currentUser) return;
    let busy = false;
    const tick = async () => {
      setTodayStr(hotelService.getTodayDateString());
      if (busy) return;
      busy = true;
      try {
        await loadDatabaseData();
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') tick();
    }, 60000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') tick();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [currentUser, loadDatabaseData]);

  // Free right now: not occupied / cleaning / under repair, and not held today by an
  // advance or event booking.
  const availableRooms = useMemo(() => {
    // Free today: not held by a checked-in guest or by an advance / event booking.
    const states = hotelService.getRoomStates(rooms, bookings, todayStr);
    return rooms.filter((r) => !states.has(r.id));
  }, [rooms, bookings, todayStr]);

  // The Check-In and Check-Out tabs (see hotelService.getFrontDesk).
  const frontDesk = useMemo(() => hotelService.getFrontDesk(bookings, todayStr), [bookings, todayStr]);
  const todayArrivals = useMemo(() => [...frontDesk.arrivals, ...frontDesk.inHouse], [frontDesk]);
  const todayDepartures = useMemo(() => [...frontDesk.dueOut, ...frontDesk.leftToday], [frontDesk]);

  const todayBookings = useMemo(
    () => bookings.filter((b) => (b.createdAt === todayStr || b.checkInDate === todayStr) && b.status !== 'cancelled'),
    [bookings, todayStr]
  );

  const advanceBookings = useMemo(
    () => bookings.filter((b) => b.status === 'confirmed' || b.status === 'pending'),
    [bookings]
  );

  // Computed Summaries strictly from database records
  const kpis = useMemo(
    () => hotelService.calculateHotelKPIs(selectedHotelId, rooms, bookings),
    [selectedHotelId, rooms, bookings]
  );

  const dailySummary = useMemo(
    () => hotelService.calculateDailySummary(selectedHotelId, rooms, folios, expenses),
    [selectedHotelId, rooms, folios, expenses]
  );

  const attendanceSummary = useMemo(
    () => hotelService.getAttendanceSummary(staff),
    [staff]
  );

  const billingSummary = useMemo(
    () => hotelService.getBillingSummary(folios),
    [folios]
  );

  const advanceBookingSummary = useMemo(
    () => hotelService.getAdvanceBookingSummary(bookings),
    [bookings]
  );

  const expensesSummary = useMemo(
    () => hotelService.getExpensesSummary(expenses),
    [expenses]
  );

  const operationalModules = useMemo(
    () =>
      hotelService.getOperationalModules(
        attendanceSummary,
        advanceBookingSummary,
        todayArrivals.length,
        billingSummary,
        expensesSummary
      ),
    [attendanceSummary, advanceBookingSummary, todayArrivals.length, billingSummary, expensesSummary]
  );

  // Menu catalog
  const menuCatalog: DiningOrderItem[] = useMemo(() => [
    { id: 'menu-1', name: 'Paneer Tikka Angaar', price: 320, quantity: 0, category: 'Starters' },
    { id: 'menu-2', name: 'Dal Baati Churma Royal Platter', price: 450, quantity: 0, category: 'Mains' },
    { id: 'menu-3', name: 'Subz Dum Biryani with Raita', price: 380, quantity: 0, category: 'Mains' },
    { id: 'menu-4', name: 'Gatte Ki Sabzi with Phulkas', price: 280, quantity: 0, category: 'Mains' },
    { id: 'menu-5', name: 'Royal Kesar Badam Lassi', price: 140, quantity: 0, category: 'Beverages' },
  ], []);

  // --- ACTIONS & MUTATIONS (PERSIST DIRECTLY TO TIDB CLOUD DATABASE) ---
  const checkInGuest = useCallback(
    async (bookingId: string, roomId: string): Promise<{ ok: boolean; message?: string }> => {
      try {
        const room = rooms.find((r) => r.id === roomId);
        await apiClient.checkInGuest(bookingId, roomId, room?.roomNumber);
        await loadDatabaseData();
        return { ok: true };
      } catch (err: any) {
        console.error('Check-in error:', err);
        // Someone may have changed the rooms meanwhile: show the latest state with the reason.
        loadDatabaseData();
        return { ok: false, message: err?.message };
      }
    },
    [rooms, loadDatabaseData]
  );

  const checkOutGuest = useCallback(
    async (
      bookingId: string,
      settlement?: { extras?: { description: string; amount: number }[]; discount?: number; paymentMethod?: string }
    ) => {
      try {
        const bill = await apiClient.checkOutGuest(bookingId, settlement || {});
        await loadDatabaseData();
        return { ok: true, bill };
      } catch (err: any) {
        console.error('Check-out error:', err);
        loadDatabaseData();
        return { ok: false, message: err?.message };
      }
    },
    [loadDatabaseData]
  );

  const updateBooking = useCallback(
    async (bookingId: string, changes: Parameters<typeof apiClient.updateBooking>[1]) => {
      try {
        await apiClient.updateBooking(bookingId, changes);
        await loadDatabaseData();
        return { ok: true };
      } catch (err: any) {
        return { ok: false, message: err?.message };
      }
    },
    [loadDatabaseData]
  );

  const setBookingRooms = useCallback(
    async (bookingId: string, roomIds: string[]) => {
      try {
        const r = await apiClient.setBookingRooms(bookingId, roomIds);
        await loadDatabaseData();
        return { ok: true, roomNumbers: r.roomNumbers };
      } catch (err: any) {
        loadDatabaseData();
        return { ok: false, message: err?.message };
      }
    },
    [loadDatabaseData]
  );

  const reassignRoom = useCallback(
    async (bookingId: string, newRoomId: string) => {
      try {
        const targetRoom = rooms.find((r) => r.id === newRoomId);
        if (!targetRoom) return { success: false, message: 'Target room not found' };
        await apiClient.reassignRoom(bookingId, newRoomId, targetRoom.roomNumber, targetRoom.category);
        await loadDatabaseData();
        return { success: true };
      } catch (err: any) {
        return { success: false, message: err.message };
      }
    },
    [rooms, loadDatabaseData]
  );

  const isRoomAvailable = useCallback(
    (roomId: string, checkInDate: string, checkOutDate: string, excludeBookingId?: string): boolean => {
      return hotelService.isRoomAvailable(roomId, checkInDate, checkOutDate, rooms, bookings, excludeBookingId);
    },
    [rooms, bookings]
  );

  const getAvailableRoomsForDates = useCallback(
    (checkInDate: string, checkOutDate: string, excludeBookingId?: string): Room[] => {
      return hotelService.getAvailableRooms(selectedHotelId, rooms, bookings, checkInDate, checkOutDate, excludeBookingId);
    },
    [selectedHotelId, rooms, bookings]
  );

  const updateRoomStatus = useCallback(
    async (roomId: string, status: RoomStatus, housekeeping?: HousekeepingStatus) => {
      try {
        await apiClient.updateRoomStatus(roomId, status, housekeeping);
        await loadDatabaseData();
      } catch (err) {
        console.error('Update room status error:', err);
      }
    },
    [loadDatabaseData]
  );

  const updateStaffAttendance = useCallback(
    async (staffId: string, status: AttendanceStatus, checkInTime?: string) => {
      try {
        await apiClient.recordAttendance({
          staffId,
          hotelId: selectedHotelId,
          status,
          checkInTime,
        });
        await loadDatabaseData();
      } catch (err) {
        console.error('Update attendance error:', err);
      }
    },
    [selectedHotelId, loadDatabaseData]
  );

  const createBooking = useCallback(
    async (bookingData: Omit<Booking, 'id' | 'bookingReference' | 'createdAt'>): Promise<any> => {
      try {
        const res = await apiClient.createBooking(bookingData);
        await loadDatabaseData();
        return res;
      } catch (err) {
        console.error('Create booking error:', err);
        throw err;
      }
    },
    [loadDatabaseData]
  );

  const cancelBooking = useCallback(
    async (bookingId: string) => {
      try {
        await apiClient.cancelBooking(bookingId);
        await loadDatabaseData();
      } catch (err: any) {
        // e.g. the guest has checked in meanwhile (the server then refuses): say why.
        console.error('Cancel booking error:', err);
        Alert.alert('Booking Not Cancelled', err?.message || 'Could not cancel the booking. Please try again.');
      }
    },
    [loadDatabaseData]
  );

  const settleFolio = useCallback(
    async (folioId: string, paymentMethod: string) => {
      try {
        await apiClient.settleFolio(folioId, paymentMethod);
        await loadDatabaseData();
      } catch (err) {
        console.error('Settle folio error:', err);
      }
    },
    [loadDatabaseData]
  );

  const addFolioCharge = useCallback(
    async (folioId: string, item: { description: string; category: ChargeCategory; amount: number }) => {
      try {
        await apiClient.addFolioItem(folioId, item);
        await loadDatabaseData();
      } catch (err) {
        console.error('Add folio charge error:', err);
      }
    },
    [loadDatabaseData]
  );

  const addStaffMember = useCallback(
    async (staffData: Omit<StaffMember, 'id' | 'employeeCode'>): Promise<any> => {
      try {
        const res = await apiClient.createStaff(staffData);
        await loadDatabaseData();
        return res;
      } catch (err) {
        console.error('Add staff error:', err);
        throw err;
      }
    },
    [loadDatabaseData]
  );

  const recordExpense = useCallback(
    async (expenseData: Omit<ExpenseRecord, 'id' | 'date'>): Promise<any> => {
      try {
        const res = await apiClient.recordExpense(expenseData);
        await loadDatabaseData();
        return res;
      } catch (err) {
        console.error('Record expense error:', err);
        throw err;
      }
    },
    [loadDatabaseData]
  );

  const createBanquet = useCallback(
    async (eventData: Omit<BanquetEvent, 'id'>): Promise<any> => {
      const res = await apiClient.createBanquet(eventData);
      await loadDatabaseData();
      return res;
    },
    [loadDatabaseData]
  );

  const updateBanquetStatus = useCallback(
    async (eventId: string, status: BanquetEvent['status']) => {
      await loadDatabaseData();
    },
    [loadDatabaseData]
  );

  const createDiningOrder = useCallback(
    async (orderData: Omit<DiningOrder, 'id' | 'orderNumber' | 'createdAt'>): Promise<any> => {
      const res = await apiClient.createDiningOrder(orderData);
      await loadDatabaseData();
      return res;
    },
    [loadDatabaseData]
  );

  const updateDiningOrderStatus = useCallback(
    async (orderId: string, status: DiningOrder['status']) => {
      await loadDatabaseData();
    },
    [loadDatabaseData]
  );

  const createHousekeepingTicket = useCallback(
    async (ticketData: Omit<HousekeepingTicket, 'id' | 'requestedTime'>): Promise<any> => {
      const res = await apiClient.createHousekeepingTicket(ticketData);
      await loadDatabaseData();
      return res;
    },
    [loadDatabaseData]
  );

  const updateHousekeepingTicketStatus = useCallback(
    async (ticketId: string, status: HousekeepingTicket['status']) => {
      await loadDatabaseData();
    },
    [loadDatabaseData]
  );

  const createSpaBooking = useCallback(
    async (bookingData: Omit<SpaBooking, 'id' | 'bookingRef' | 'gstAmount' | 'totalAmount'>): Promise<any> => {
      const res = await apiClient.createSpaBooking(bookingData);
      await loadDatabaseData();
      return res;
    },
    [loadDatabaseData]
  );

  const updateSpaBookingStatus = useCallback(
    async (bookingId: string, status: SpaBooking['status']) => {
      await loadDatabaseData();
    },
    [loadDatabaseData]
  );

  const createConciergeBooking = useCallback(
    async (bookingData: Omit<ConciergeBooking, 'id' | 'bookingRef' | 'gstAmount' | 'totalAmount'>): Promise<any> => {
      const res = await apiClient.createConciergeBooking(bookingData);
      await loadDatabaseData();
      return res;
    },
    [loadDatabaseData]
  );

  const updateConciergeBookingStatus = useCallback(
    async (bookingId: string, status: ConciergeBooking['status']) => {
      await loadDatabaseData();
    },
    [loadDatabaseData]
  );

  const createShiftHandover = useCallback(
    async (handoverData: Omit<ShiftHandover, 'id' | 'timestamp'>): Promise<any> => {
      const res = await apiClient.createShiftHandover(handoverData);
      await loadDatabaseData();
      return res;
    },
    [loadDatabaseData]
  );

  const resetData = useCallback(() => {
    loadDatabaseData();
  }, [loadDatabaseData]);

  const value: HotelContextType = {
    currentUser,
    isRestoringSession,
    setCurrentUser,
    login,
    logout,
    signOutNotice,
    clearSignOutNotice,
    selectedHotelId,
    selectedHotel,
    hotels,
    switchHotel,
    adminHotelView,
    setAdminHotelView,
    isLoading,
    error,
    kpis,
    dailySummary,
    operationalModules,
    rooms,
    todayStr,
    allRooms,
    allBookings,
    allFolios,
    allExpenses,
    availableRooms,
    bookings,
    todayArrivals,
    todayDepartures,
    todayBookings,
    advanceBookings,
    staff,
    folios,
    expenses,
    banquets,
    diningOrders,
    housekeepingTickets,
    menuCatalog,
    spaTreatments,
    spaBookings,
    excursions,
    conciergeBookings,
    shiftHandovers,
    attendanceSummary,
    billingSummary,
    advanceBookingSummary,
    expensesSummary,
    checkInGuest,
    checkOutGuest,
    updateBooking,
    setBookingRooms,
    reassignRoom,
    isRoomAvailable,
    getAvailableRoomsForDates,
    updateRoomStatus,
    updateStaffAttendance,
    createBooking,
    cancelBooking,
    settleFolio,
    addFolioCharge,
    addStaffMember,
    recordExpense,
    createBanquet,
    updateBanquetStatus,
    createDiningOrder,
    updateDiningOrderStatus,
    createHousekeepingTicket,
    updateHousekeepingTicketStatus,
    createSpaBooking,
    updateSpaBookingStatus,
    createConciergeBooking,
    updateConciergeBookingStatus,
    createShiftHandover,
    resetData,
    refresh: () => loadDatabaseData(),
  };

  return <HotelContext.Provider value={value}>{children}</HotelContext.Provider>;
};

export const useHotel = (): HotelContextType => {
  const context = useContext(HotelContext);
  if (!context) {
    throw new Error('useHotel must be used within a HotelProvider');
  }
  return context;
};
