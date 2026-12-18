/**
 * ResortOS - Staff Salary Advances Screen (Admin Only)
 * Record, view, and track staff salary advance loans and auto-deduction status.
 */

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  TouchableOpacity,
  Modal,
  Alert,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { colors } from '../theme/colors';
import { typography } from '../theme/typography';
import { spacing, borderRadius, shadows } from '../theme/spacing';
import { useNavigation } from '../hooks/useNavigation';
import { useHotel } from '../hooks/useHotel';
import { Header } from '../components/common/Header';
import { Card } from '../components/common/Card';
import { Badge } from '../components/common/Badge';
import { Icon } from '../components/common/Icon';
import { Input } from '../components/common/Input';
import { Button } from '../components/common/Button';
import { StaffAdvance, StaffMember } from '../types/hotel';
import { istToday } from '../components/common/MiniCalendarModal';
import { formatCurrency } from '../utils/formatters';
import { apiClient } from '../services/apiClient';

export const SalaryAdvancesScreen: React.FC = () => {
  const { goBack } = useNavigation();
  // The admin's hotel view, shared across the app and kept until changed.
  const { hotels, adminHotelView: filterHotel, setAdminHotelView: setFilterHotel } = useHotel();

  const [advances, setAdvances] = useState<StaffAdvance[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [modalVisible, setModalVisible] = useState(false);

  // Staff (all hotels) so every advance can show the employee's salary and what is left to pay.
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [selectedStaffId, setSelectedStaffId] = useState('');
  const [linkTarget, setLinkTarget] = useState<StaffAdvance | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiClient
      .getStaff('all')
      .then(setStaffList)
      .catch(() => setStaffList([]));
  }, []);

  const staffById = useMemo(() => new Map(staffList.map((m) => [m.id, m])), [staffList]);
  /** Advances not yet deducted, per staff member. */
  const pendingByStaff = useMemo(() => {
    const m = new Map<string, number>();
    advances.forEach((a) => {
      if (!a.isDeducted && staffById.has(a.staffId)) m.set(a.staffId, (m.get(a.staffId) || 0) + a.amount);
    });
    return m;
  }, [advances, staffById]);
  const hotelName = (id: string) => hotels.find((h) => h.id === id)?.name || id;

  // Form states
  const [staffName, setStaffName] = useState('');
  const [targetHotelId, setTargetHotelId] = useState(hotels[0]?.id || '');
  const [amount, setAmount] = useState('2000');
  const [reason, setReason] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'Cash' | 'UPI' | 'Bank Transfer'>('Cash');
  const [advanceDate, setAdvanceDate] = useState(istToday());

  const fetchAdvances = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiClient.getSalaryAdvances(filterHotel === 'all' ? undefined : filterHotel);
      setAdvances(data);
    } catch (err: any) {
      setLoadError(err.message || 'Failed to load salary advances from database');
    } finally {
      setLoading(false);
    }
  }, [filterHotel]);

  useEffect(() => {
    fetchAdvances();
  }, [fetchAdvances]);

  const filteredAdvances = useMemo(() => {
    if (filterHotel === 'all') return advances;
    return advances.filter((a) => a.hotelId === filterHotel);
  }, [advances, filterHotel]);

  const totalOutstanding = useMemo(() => {
    return filteredAdvances
      .filter((a) => !a.isDeducted)
      .reduce((sum, a) => sum + a.amount, 0);
  }, [filteredAdvances]);

  const selectedStaff = staffById.get(selectedStaffId);
  const formAmount = parseFloat(amount) || 0;
  const formSalary = selectedStaff?.monthlySalary || 0;
  const formPending = selectedStaff ? pendingByStaff.get(selectedStaff.id) || 0 : 0;
  const formPayable = formSalary - formPending - formAmount;
  // Client rule: at most MAX_ADVANCES_PER_MONTH advances per staff member per month (the server enforces it too).
  const MAX_ADVANCES_PER_MONTH = 3;
  const formMonth = advanceDate.slice(0, 7);
  const formMonthLabel = /^\d{4}-\d{2}$/.test(formMonth)
    ? new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${formMonth}-01T00:00:00Z`))
    : 'this month';
  const advancesThisMonth = selectedStaff
    ? advances.filter((a) => a.staffId === selectedStaff.id && (a.advanceDate || '').slice(0, 7) === formMonth).length
    : 0;
  const limitReached = advancesThisMonth >= MAX_ADVANCES_PER_MONTH;

  const handleCreateAdvance = async () => {
    if (!selectedStaff) {
      Alert.alert('Choose Staff', 'Tap the staff member who is taking the advance.');
      return;
    }
    if (formAmount <= 0) {
      Alert.alert('Required Field', 'Enter the advance amount.');
      return;
    }
    if (limitReached) {
      Alert.alert(
        'Advance Limit Reached',
        `${selectedStaff.fullName} has already taken ${advancesThisMonth} advances in ${formMonthLabel}. No more than ${MAX_ADVANCES_PER_MONTH} advances are allowed in a month.`
      );
      return;
    }
    const save = async () => {
      setSaving(true);
      try {
        await apiClient.createSalaryAdvance({
          staffId: selectedStaff.id,
          hotelId: selectedStaff.hotelId,
          advanceDate,
          amount: formAmount,
          reason: reason || 'Salary advance',
          paymentMethod,
        });
        setModalVisible(false);
        await fetchAdvances();
        Alert.alert(
          'Advance Recorded',
          `${selectedStaff.fullName}: ${formatCurrency(formAmount)} will be deducted from this month's salary.\n\nMonthly salary: ${formatCurrency(formSalary)}\nTotal advances to deduct: ${formatCurrency(formPending + formAmount)}\nSalary payable after deduction: ${formatCurrency(formPayable)}`
        );
      } catch (err: any) {
        Alert.alert('Save Error', err.message || 'Failed to record salary advance');
      } finally {
        setSaving(false);
      }
    };
    if (formPayable < 0) {
      Alert.alert(
        'Advance Exceeds Salary',
        `Total advances (${formatCurrency(formPending + formAmount)}) are more than the monthly salary (${formatCurrency(formSalary)}). Record it anyway?`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Record Anyway', onPress: save },
        ]
      );
      return;
    }
    save();
  };

  const handleLink = async (adv: StaffAdvance, staff: StaffMember) => {
    try {
      await apiClient.linkSalaryAdvance(adv.id, staff.id);
      setLinkTarget(null);
      await fetchAdvances();
    } catch (err: any) {
      Alert.alert('Not Linked', err.message || 'Could not link this advance.');
    }
  };

  const toggleDeducted = async (adv: StaffAdvance) => {
    const nextDeducted = !adv.isDeducted;
    const nextMonth = nextDeducted ? 'Manually Settled' : 'Pending Deduction';
    try {
      await apiClient.toggleSalaryAdvanceDeducted(adv.id, nextDeducted, nextMonth);
      await fetchAdvances();
    } catch (err: any) {
      Alert.alert('Update Error', err.message || 'Failed to update advance deduction status');
    }
  };

  return (
    <SafeAreaView style={styles.safeArea}>
      <Header
        title="Staff Salary Advances"
        subtitle="Admin Access • Advance Recording & Deductions"
        showBack
        onBack={goBack}
        rightAction={
          <Button
            title="+ New Advance"
            size="sm"
            variant="primary"
            onPress={() => {
              setStaffName('');
              setSelectedStaffId('');
              setTargetHotelId(filterHotel !== 'all' ? filterHotel : hotels[0]?.id || '');
              setAmount('');
              setReason('');
              setAdvanceDate(istToday());
              setModalVisible(true);
            }}
          />
        }
      />

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Outstanding Advance Banner */}
        <View style={styles.banner}>
          <View style={styles.bannerIcon}>
            <Icon name="arrow-down-circle" size={24} color={colors.error} />
          </View>
          <View style={styles.bannerTextCol}>
            <Text style={styles.bannerTitle}>Active Unrecovered Advances</Text>
            <Text style={styles.bannerAmount}>{formatCurrency(totalOutstanding)}</Text>
            <Text style={styles.bannerSub}>Automatically deducted in monthly payroll calculation</Text>
          </View>
        </View>

        {/* Filter Bar */}
        <View style={styles.filterBar}>
          <TouchableOpacity
            style={[styles.chip, filterHotel === 'all' && styles.chipActive]}
            onPress={() => setFilterHotel('all')}
          >
            <Text style={[styles.chipText, filterHotel === 'all' && styles.chipTextActive]}>
              All Hotels
            </Text>
          </TouchableOpacity>
          {hotels.map((h) => (
            <TouchableOpacity
              key={h.id}
              style={[styles.chip, filterHotel === h.id && styles.chipActive]}
              onPress={() => setFilterHotel(h.id)}
            >
              <Text style={[styles.chipText, filterHotel === h.id && styles.chipTextActive]}>{h.name}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Advances List */}
        <Text style={styles.sectionHeader}>Advance Records ({filteredAdvances.length})</Text>

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={colors.primaryNavy} />
            <Text style={styles.loadingText}>Loading salary advances from database...</Text>
          </View>
        ) : loadError ? (
          <View style={styles.errorBox}>
            <Icon name="alert-circle" size={32} color={colors.error} />
            <Text style={styles.errorText}>{loadError}</Text>
            <Button title="Retry" size="sm" variant="outline" onPress={fetchAdvances} style={{ marginTop: 8 }} />
          </View>
        ) : filteredAdvances.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={styles.emptyText}>No salary advances found in database for this selection.</Text>
          </View>
        ) : (
          filteredAdvances.map((adv) => {
            const member = staffById.get(adv.staffId);
            const salary = member?.monthlySalary || 0;
            const pending = member ? pendingByStaff.get(member.id) || 0 : 0;
            return (
            <Card key={adv.id} padding="lg" variant="elevated" style={styles.advCard}>
              <View style={styles.cardHeader}>
                <View style={styles.staffBlock}>
                  <Text style={styles.staffName}>{member?.fullName || adv.staffName}</Text>
                  <Text style={styles.roleSub}>
                    {member?.role || adv.staffRole} • {hotelName(adv.hotelId)}
                  </Text>
                </View>
                <Badge
                  label={adv.isDeducted ? 'DEDUCTED' : 'PENDING'}
                  variant={adv.isDeducted ? 'success' : 'warning'}
                  size="sm"
                />
              </View>

              <View style={styles.infoBox}>
                {member ? (
                  <View style={styles.salaryBox}>
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Monthly Salary:</Text>
                      <Text style={styles.infoValStrong}>{formatCurrency(salary)}</Text>
                    </View>
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>This Advance:</Text>
                      <Text style={styles.amountText}>− {formatCurrency(adv.amount)}</Text>
                    </View>
                    {adv.isDeducted ? (
                      <Text style={styles.salaryNote}>Already deducted ({adv.deductedMonth}).</Text>
                    ) : (
                      <>
                        {pending !== adv.amount ? (
                          <View style={styles.infoRow}>
                            <Text style={styles.infoLabel}>All Pending Advances:</Text>
                            <Text style={styles.amountText}>− {formatCurrency(pending)}</Text>
                          </View>
                        ) : null}
                        <View style={[styles.infoRow, styles.payableRow]}>
                          <Text style={styles.payableLabel}>Salary Payable After Deduction:</Text>
                          <Text style={[styles.payableVal, salary - pending < 0 && { color: colors.error }]}>
                            {formatCurrency(salary - pending)}
                          </Text>
                        </View>
                      </>
                    )}
                  </View>
                ) : (
                  <>
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Advance Amount:</Text>
                      <Text style={styles.amountText}>{formatCurrency(adv.amount)}</Text>
                    </View>
                    <View style={styles.unlinkedBox}>
                      <Icon name="alert-triangle" size={14} color={colors.warning} />
                      <Text style={styles.unlinkedText}>
                        Not linked to a staff member, so payroll cannot deduct it. Tap "Link to Staff".
                      </Text>
                    </View>
                  </>
                )}
                <View style={styles.infoRow}>
                  <Text style={styles.infoLabel}>Disbursement Date:</Text>
                  <Text style={styles.infoVal}>{adv.advanceDate}</Text>
                </View>
                <View style={styles.infoRow}>
                  <Text style={styles.infoLabel}>Payment Mode:</Text>
                  <Text style={styles.infoVal}>{adv.paymentMethod}</Text>
                </View>
                <View style={styles.infoRow}>
                  <Text style={styles.infoLabel}>Reason:</Text>
                  <Text style={styles.infoVal}>{adv.reason}</Text>
                </View>
                <View style={styles.infoRow}>
                  <Text style={styles.infoLabel}>Deduction Status:</Text>
                  <Text style={[styles.infoVal, { color: adv.isDeducted ? colors.success : colors.textSecondary }]}>
                    {adv.deductedMonth}
                  </Text>
                </View>
              </View>

              <View style={styles.cardActions}>
                {!member ? (
                  <TouchableOpacity style={[styles.toggleBtn, styles.linkBtn]} onPress={() => setLinkTarget(adv)}>
                    <Icon name="user-check" size={14} color={colors.accentBlue} />
                    <Text style={[styles.toggleBtnText, { color: colors.accentBlue }]}>Link to Staff</Text>
                  </TouchableOpacity>
                ) : null}
                <TouchableOpacity
                  style={[
                    styles.toggleBtn,
                    adv.isDeducted ? styles.undeductBtn : styles.deductBtn,
                  ]}
                  onPress={() => toggleDeducted(adv)}
                >
                  <Icon
                    name={adv.isDeducted ? 'rotate-ccw' : 'check'}
                    size={14}
                    color={adv.isDeducted ? colors.textSecondary : '#047857'}
                  />
                  <Text
                    style={[
                      styles.toggleBtnText,
                      { color: adv.isDeducted ? colors.textSecondary : '#047857' },
                    ]}
                  >
                    {adv.isDeducted ? 'Mark as Pending' : 'Mark as Deducted'}
                  </Text>
                </TouchableOpacity>
              </View>
            </Card>
            );
          })
        )}
      </ScrollView>

      {/* Link an old advance to a staff member */}
      <Modal visible={!!linkTarget} transparent animationType="fade" onRequestClose={() => setLinkTarget(null)}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Link advance to staff</Text>
              <TouchableOpacity onPress={() => setLinkTarget(null)}>
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>
            <Text style={styles.roleSub}>
              {linkTarget ? `"${linkTarget.staffName}" • ${formatCurrency(linkTarget.amount)} • ${hotelName(linkTarget.hotelId)}` : ''}
            </Text>
            <ScrollView style={{ maxHeight: 360, marginTop: spacing.md }}>
              {staffList
                .filter((m) => linkTarget && m.hotelId === linkTarget.hotelId)
                .map((m) => (
                  <TouchableOpacity key={m.id} style={styles.staffPickRow} onPress={() => linkTarget && handleLink(linkTarget, m)}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.staffPickName}>{m.fullName}</Text>
                      <Text style={styles.staffPickMeta}>
                        {m.role} • {formatCurrency(m.monthlySalary || 0)}/month
                      </Text>
                    </View>
                    <Icon name="chevron-right" size={18} color={colors.textMuted} />
                  </TouchableOpacity>
                ))}
              {linkTarget && staffList.filter((m) => m.hotelId === linkTarget.hotelId).length === 0 ? (
                <Text style={styles.emptyText}>No staff in this hotel yet. Add them in Staff Management first.</Text>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* New Advance Modal */}
      <Modal
        visible={modalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setModalVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={styles.modalOverlay}
        >
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Record Staff Salary Advance</Text>
              <TouchableOpacity onPress={() => setModalVisible(false)}>
                <Icon name="x" size={22} color={colors.textSecondary} />
              </TouchableOpacity>
            </View>

            <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
              <Text style={styles.formSectionLabel}>Hotel *</Text>
              <View style={styles.hotelSelectRow}>
                {hotels.map((h) => (
                  <TouchableOpacity
                    key={h.id}
                    style={[styles.hotelOptBtn, targetHotelId === h.id && styles.hotelOptBtnActive]}
                    onPress={() => {
                      setTargetHotelId(h.id);
                      setSelectedStaffId('');
                    }}
                  >
                    <Text style={[styles.hotelOptText, targetHotelId === h.id && styles.hotelOptTextActive]}>{h.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Text style={styles.formSectionLabel}>Staff Member *</Text>
              <View style={styles.staffChipWrap}>
                {staffList
                  .filter((m) => m.hotelId === targetHotelId)
                  .map((m) => (
                    <TouchableOpacity
                      key={m.id}
                      style={[styles.staffChip, selectedStaffId === m.id && styles.staffChipActive]}
                      onPress={() => setSelectedStaffId(m.id)}
                    >
                      <Text style={[styles.staffChipText, selectedStaffId === m.id && styles.staffChipTextActive]}>
                        {m.fullName}
                      </Text>
                    </TouchableOpacity>
                  ))}
                {staffList.filter((m) => m.hotelId === targetHotelId).length === 0 ? (
                  <Text style={styles.emptyText}>No staff in this hotel. Add them in Staff Management first.</Text>
                ) : null}
              </View>
              <Input
                label="Advance Amount (₹ INR) *"
                placeholder="2000"
                value={amount}
                onChangeText={setAmount}
                keyboardType="numeric"
              />
              <Input
                label="Disbursement Date"
                placeholder="YYYY-MM-DD"
                value={advanceDate}
                onChangeText={setAdvanceDate}
              />
              <Input
                label="Reason / Purpose"
                placeholder="e.g. Medical emergency, urgent travel"
                value={reason}
                onChangeText={setReason}
              />

              {selectedStaff ? (
                <View style={styles.salaryBox}>
                  <View style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Advances in {formMonthLabel}:</Text>
                    <Text style={[styles.infoValStrong, limitReached && { color: colors.error }]}>
                      {advancesThisMonth} of {MAX_ADVANCES_PER_MONTH}
                    </Text>
                  </View>
                  {limitReached ? (
                    <View style={styles.unlinkedBox}>
                      <Icon name="alert-triangle" size={14} color={colors.error} />
                      <Text style={[styles.unlinkedText, { color: colors.error }]}>
                        Limit reached: no more than {MAX_ADVANCES_PER_MONTH} advances are allowed in a month.
                      </Text>
                    </View>
                  ) : null}
                  <View style={styles.infoRow}>
                    <Text style={styles.infoLabel}>Monthly Salary:</Text>
                    <Text style={styles.infoValStrong}>{formatCurrency(formSalary)}</Text>
                  </View>
                  {formPending > 0 ? (
                    <View style={styles.infoRow}>
                      <Text style={styles.infoLabel}>Earlier Advances (not deducted):</Text>
                      <Text style={styles.amountText}>− {formatCurrency(formPending)}</Text>
                    </View>
                  ) : null}
                  <View style={styles.infoRow}>
                    <Text style={styles.infoLabel}>This Advance:</Text>
                    <Text style={styles.amountText}>− {formatCurrency(formAmount)}</Text>
                  </View>
                  <View style={[styles.infoRow, styles.payableRow]}>
                    <Text style={styles.payableLabel}>Salary Payable This Month:</Text>
                    <Text style={[styles.payableVal, formPayable < 0 && { color: colors.error }]}>
                      {formatCurrency(formPayable)}
                    </Text>
                  </View>
                </View>
              ) : null}

              {/* Payment Method Selector */}
              <Text style={styles.formSectionLabel}>Disbursement Payment Mode *</Text>
              <View style={styles.hotelSelectRow}>
                {(['Cash', 'UPI', 'Bank Transfer'] as const).map((m) => (
                  <TouchableOpacity
                    key={m}
                    style={[
                      styles.hotelOptBtn,
                      paymentMethod === m && styles.hotelOptBtnActive,
                    ]}
                    onPress={() => setPaymentMethod(m)}
                  >
                    <Text
                      style={[
                        styles.hotelOptText,
                        paymentMethod === m && styles.hotelOptTextActive,
                      ]}
                    >
                      {m}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <Button
                title="Record & Disburse Advance"
                onPress={handleCreateAdvance}
                loading={saving}
                disabled={saving || limitReached}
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
  salaryBox: {
    backgroundColor: colors.surfaceSubtle,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.sm,
  },
  infoValStrong: { ...typography.bodySemiBold, color: colors.textPrimary },
  payableRow: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.xs, marginTop: spacing.xs },
  payableLabel: { ...typography.captionBold, color: colors.textPrimary, flex: 1 },
  payableVal: { ...typography.bodySemiBold, color: colors.success },
  salaryNote: { ...typography.caption, color: colors.success, marginTop: 2 },
  unlinkedBox: {
    flexDirection: 'row',
    gap: spacing.xs,
    backgroundColor: colors.warningLight,
    borderRadius: borderRadius.sm,
    padding: spacing.sm,
    marginTop: spacing.xs,
  },
  unlinkedText: { ...typography.caption, color: colors.warning, flex: 1 },
  linkBtn: { borderColor: colors.infoBorder, backgroundColor: colors.infoLight, marginRight: spacing.sm },
  staffPickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  staffPickName: { ...typography.bodySemiBold, color: colors.textPrimary },
  staffPickMeta: { ...typography.caption, color: colors.textSecondary },
  staffChipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.md },
  staffChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 3,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSubtle,
  },
  staffChipActive: { backgroundColor: colors.primaryNavy, borderColor: colors.primaryNavy },
  staffChipText: { ...typography.captionMedium, color: colors.textSecondary },
  staffChipTextActive: { color: colors.textInverse },
  safeArea: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  scrollContent: {
    padding: spacing.md,
    paddingBottom: spacing.xxl,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FCA5A5',
    borderRadius: borderRadius.lg,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  bannerIcon: {
    marginRight: spacing.md,
  },
  bannerTextCol: {
    flex: 1,
  },
  bannerTitle: {
    ...typography.caption,
    color: '#991B1B',
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  bannerAmount: {
    ...typography.h2,
    color: '#DC2626',
    fontWeight: '800',
    marginTop: 2,
  },
  bannerSub: {
    ...typography.caption,
    color: '#7F1D1D',
    marginTop: 2,
    fontSize: 11,
  },
  filterBar: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginBottom: spacing.md,
  },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.full,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  chipActive: {
    backgroundColor: colors.primaryNavy,
    borderColor: colors.primaryNavy,
  },
  chipText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
  },
  chipTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  sectionHeader: {
    ...typography.h3,
    color: colors.textPrimary,
    marginBottom: spacing.sm,
    paddingHorizontal: 2,
  },
  advCard: {
    marginBottom: spacing.md,
    borderRadius: borderRadius.lg,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  staffBlock: {
    flex: 1,
  },
  staffName: {
    ...typography.subtitle1,
    color: colors.textPrimary,
    fontWeight: '700',
  },
  roleSub: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  infoBox: {
    backgroundColor: '#F8FAFC',
    borderRadius: borderRadius.md,
    padding: spacing.md,
    marginBottom: spacing.sm,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  infoLabel: {
    ...typography.caption,
    color: colors.textSecondary,
  },
  amountText: {
    ...typography.subtitle2,
    color: '#DC2626',
    fontWeight: '800',
  },
  infoVal: {
    ...typography.captionMedium,
    color: colors.textPrimary,
  },
  cardActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  toggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.md,
  },
  deductBtn: {
    backgroundColor: '#ECFDF5',
  },
  undeductBtn: {
    backgroundColor: '#F1F5F9',
  },
  toggleBtnText: {
    ...typography.captionMedium,
    marginLeft: 4,
    fontWeight: '600',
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
    maxHeight: '90%',
    ...shadows.lg,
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
  formSectionLabel: {
    ...typography.subtitle2,
    color: colors.textPrimary,
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
  },
  hotelSelectRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  hotelOptBtn: {
    flex: 1,
    paddingVertical: spacing.sm,
    borderRadius: borderRadius.md,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
  },
  hotelOptBtnActive: {
    backgroundColor: colors.primaryNavy,
  },
  hotelOptText: {
    ...typography.captionMedium,
    color: colors.textSecondary,
  },
  hotelOptTextActive: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
  modalSaveBtn: {
    marginTop: spacing.md,
    marginBottom: spacing.md,
  },
  centerBox: {
    padding: spacing.xl,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingText: {
    ...typography.caption,
    color: colors.textSecondary,
    marginTop: spacing.sm,
  },
  errorBox: {
    padding: spacing.lg,
    alignItems: 'center',
    backgroundColor: '#FEF2F2',
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: '#FECACA',
    marginVertical: spacing.md,
  },
  errorText: {
    ...typography.caption,
    color: colors.error,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  emptyBox: {
    padding: spacing.xl,
    alignItems: 'center',
  },
  emptyText: {
    ...typography.caption,
    color: colors.textMuted,
  },
});

export default SalaryAdvancesScreen;
