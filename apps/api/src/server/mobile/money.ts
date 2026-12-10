/**
 * Money rules for bookings and bills (client decision 10 Dec 2026):
 * the amount staff enter is the final price. GST (5%) is INCLUDED in it, never added on top,
 * so a bill, the collections and the dues always match the amounts typed in the app.
 */
export const GST_RATE = 0.05;

/** The GST part of a GST-inclusive amount (rounded to the rupee). */
export function gstIncluded(total: number): number {
  const t = Number(total) || 0;
  return Math.round(t - t / (1 + GST_RATE));
}

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export interface BillItem {
  id?: string;
  description?: string;
  category?: string;
  amount: number;
  date?: string;
}

export function parseItems(raw: unknown): BillItem[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export const itemsTotal = (items: BillItem[]) => round2(items.reduce((s, it) => s + (Number(it?.amount) || 0), 0));

/** Card / UPI / Cash as stored in payments.paymentMethod (enum) and on the bill (label). */
export function paymentMethodOf(v: unknown): { label: string; code: string } {
  const s = String(v || '').toLowerCase();
  if (s.includes('cash')) return { label: 'Cash', code: 'CASH' };
  if (s.includes('card')) return { label: 'Card', code: 'CREDIT_CARD' };
  return { label: 'UPI', code: 'UPI' };
}

/** "10 Dec, 01:47 pm" in India time. */
export function istStamp(d = new Date()): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}
