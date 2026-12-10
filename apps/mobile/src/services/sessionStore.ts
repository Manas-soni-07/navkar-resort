/**
 * Persists the signed-in session (token + user) in the device's secure storage
 * (Android Keystore via expo-secure-store), so staff stay signed in across app restarts.
 */
import * as SecureStore from 'expo-secure-store';
import type { CurrentUser } from '../types/hotel';

const KEY = 'resortos.session.v1';

export interface StoredSession {
  token: string;
  user: CurrentUser;
}

export const sessionStore = {
  async load(): Promise<StoredSession | null> {
    try {
      const raw = await SecureStore.getItemAsync(KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as StoredSession;
      return parsed?.token && parsed?.user ? parsed : null;
    } catch {
      return null;
    }
  },
  async save(session: StoredSession): Promise<void> {
    try {
      await SecureStore.setItemAsync(KEY, JSON.stringify(session));
    } catch {
      // Session simply will not survive a restart.
    }
  },
  async clear(): Promise<void> {
    try {
      await SecureStore.deleteItemAsync(KEY);
    } catch {
      // ignore
    }
  },
};

const VIEW_KEY = 'resortos.adminHotelView.v1';

/** The hotel view an admin last chose ('all' or a hotel id), kept across app restarts until logout. */
export const adminViewStore = {
  async load(): Promise<string | null> {
    try {
      return await SecureStore.getItemAsync(VIEW_KEY);
    } catch {
      return null;
    }
  },
  async save(hotelId: string): Promise<void> {
    try {
      await SecureStore.setItemAsync(VIEW_KEY, hotelId);
    } catch {
      // The choice simply will not survive a restart.
    }
  },
  async clear(): Promise<void> {
    try {
      await SecureStore.deleteItemAsync(VIEW_KEY);
    } catch {
      // ignore
    }
  },
};
