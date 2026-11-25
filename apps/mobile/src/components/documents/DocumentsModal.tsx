/**
 * Shows the documents attached to a booking (guest ID proofs) or an expense (receipts),
 * and lets staff add more. Adding is two clear steps:
 *   1. Select files (Camera / Gallery / PDF) - they are listed as "Not uploaded yet".
 *   2. Press "Upload" - each file shows "Uploading…" then "Uploaded".
 * Files are stored privately; each "View" opens a link that expires after 5 minutes.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  ScrollView,
} from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius } from '../../theme/spacing';
import { Button } from '../common/Button';
import { Icon } from '../common/Icon';
import { apiClient, StoredDocument } from '../../services/apiClient';
import { DocEntityType } from '../../services/documentService';
import { AttachButtons, AttachmentList, DOC_TYPE_LABELS, useAttachments } from './Attachments';

interface DocTypeOption {
  id: string;
  label: string;
}

const OPTIONS: Record<DocEntityType, DocTypeOption[]> = {
  booking: [
    { id: 'id_front', label: 'ID Front' },
    { id: 'id_back', label: 'ID Back' },
    { id: 'id_document', label: 'Other ID' },
  ],
  expense: [
    { id: 'receipt', label: 'Receipt' },
    { id: 'other', label: 'Other' },
  ],
};

interface Props {
  visible: boolean;
  onClose: () => void;
  entityType: DocEntityType;
  entityId: string;
  title: string;
  subtitle?: string;
}

export const DocumentsModal: React.FC<Props> = ({ visible, onClose, entityType, entityId, title, subtitle }) => {
  const [docs, setDocs] = useState<StoredDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [docType, setDocType] = useState<string>(OPTIONS[entityType][0].id);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const att = useAttachments();

  const load = useCallback(async () => {
    if (!entityId) return;
    setLoading(true);
    setError(null);
    try {
      setDocs(await apiClient.listDocuments(entityType, entityId));
    } catch (e: any) {
      setError(e?.message || 'Could not load documents.');
    } finally {
      setLoading(false);
    }
  }, [entityType, entityId]);

  useEffect(() => {
    if (visible) {
      setDocType(OPTIONS[entityType][0].id);
      setNotice(null);
      att.clear();
      load();
    }
  }, [visible, entityType, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleUpload = async () => {
    setNotice(null);
    const { ok, failed } = await att.uploadAll(entityType, entityId);
    await load();
    if (failed === 0) {
      setNotice({ ok: true, text: `${ok} ${ok === 1 ? 'file' : 'files'} uploaded successfully.` });
      // They now appear in "Uploaded documents" above, so drop them from the selection.
      att.clear();
    } else {
      setNotice({
        ok: false,
        text: `${ok} uploaded, ${failed} failed. Check your internet and tap Upload again.`,
      });
    }
  };

  const handleClose = () => {
    if (att.uploading) return;
    if (att.pendingCount > 0) {
      Alert.alert(
        'Files Not Uploaded',
        `You selected ${att.pendingCount} ${att.pendingCount === 1 ? 'file' : 'files'} but did not upload ${
          att.pendingCount === 1 ? 'it' : 'them'
        }. Close anyway?`,
        [
          { text: 'Go Back', style: 'cancel' },
          { text: 'Discard & Close', style: 'destructive', onPress: onClose },
        ]
      );
      return;
    }
    onClose();
  };

  const handleDelete = (doc: StoredDocument) => {
    Alert.alert('Delete Document', `Delete this ${DOC_TYPE_LABELS[doc.docType] || 'document'}? This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiClient.deleteDocument(doc.id);
            await load();
          } catch (e: any) {
            Alert.alert('Delete Failed', e?.message || 'Could not delete the document.');
          }
        },
      },
    ]);
  };

  const handleView = async (doc: StoredDocument) => {
    try {
      await Linking.openURL(doc.viewUrl);
    } catch {
      Alert.alert('Cannot Open', 'No app on this phone can open this file.');
    }
  };

  const pending = att.pendingCount;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{title}</Text>
              {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
            </View>
            <TouchableOpacity onPress={handleClose} hitSlop={12}>
              <Icon name="x" size={22} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.scroll} contentContainerStyle={{ paddingBottom: spacing.md }} keyboardShouldPersistTaps="handled">
            {entityType === 'booking' ? (
              <View style={styles.notice}>
                <Icon name="shield" size={14} color={colors.goldDark} />
                <Text style={styles.noticeText}>
                  For Aadhaar, upload the masked copy (only the last 4 digits visible). Files are private to this hotel.
                </Text>
              </View>
            ) : null}

            {/* Step 0: what is already stored */}
            <Text style={styles.sectionLabel}>Uploaded documents ({docs.length})</Text>
            {loading ? (
              <ActivityIndicator color={colors.primaryNavy} style={{ marginVertical: spacing.lg }} />
            ) : error ? (
              <Text style={styles.errorText}>{error}</Text>
            ) : docs.length === 0 ? (
              <Text style={styles.emptyText}>Nothing uploaded yet.</Text>
            ) : (
              docs.map((d) => (
                <View key={d.id} style={styles.docRow}>
                  <TouchableOpacity style={styles.thumb} onPress={() => handleView(d)}>
                    {d.contentType.startsWith('image/') ? (
                      <Image source={{ uri: d.viewUrl }} style={styles.thumbImage} />
                    ) : (
                      <Icon name="file-text" size={24} color={colors.primaryNavy} />
                    )}
                  </TouchableOpacity>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.docLabel}>{DOC_TYPE_LABELS[d.docType] || d.docType}</Text>
                    <View style={styles.uploadedBadge}>
                      <Icon name="check-circle" size={12} color={colors.success} />
                      <Text style={styles.uploadedText}>
                        Uploaded • {d.contentType === 'application/pdf' ? 'PDF' : 'Photo'}
                        {d.sizeBytes ? ` • ${Math.max(1, Math.round(d.sizeBytes / 1024))} KB` : ''}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity onPress={() => handleView(d)} style={styles.linkBtn}>
                    <Text style={styles.linkText}>View</Text>
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleDelete(d)} style={styles.linkBtn}>
                    <Text style={[styles.linkText, { color: colors.error }]}>Delete</Text>
                  </TouchableOpacity>
                </View>
              ))
            )}

            {notice ? (
              <View style={[styles.result, notice.ok ? styles.resultOk : styles.resultBad]}>
                <Icon
                  name={notice.ok ? 'check-circle' : 'alert-circle'}
                  size={16}
                  color={notice.ok ? colors.success : colors.error}
                />
                <Text style={[styles.resultText, { color: notice.ok ? colors.success : colors.error }]}>{notice.text}</Text>
              </View>
            ) : null}

            {/* Step 1: select */}
            <Text style={[styles.sectionLabel, { marginTop: spacing.lg }]}>Step 1 • Choose document type, then select file</Text>
            <View style={styles.chipRow}>
              {OPTIONS[entityType].map((o) => (
                <TouchableOpacity
                  key={o.id}
                  style={[styles.chip, docType === o.id && styles.chipActive]}
                  onPress={() => setDocType(o.id)}
                >
                  <Text style={[styles.chipText, docType === o.id && styles.chipTextActive]}>{o.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <AttachButtons onPick={(src) => att.add(src, docType)} disabled={att.uploading || att.preparing} />
            {att.preparing ? (
              <View style={styles.preparingRow}>
                <ActivityIndicator size="small" color={colors.primaryNavy} />
                <Text style={styles.preparingText}>Preparing file…</Text>
              </View>
            ) : null}

            {att.items.length > 0 ? (
              <View style={{ marginTop: spacing.md }}>
                <Text style={styles.sectionLabel}>Selected files ({att.items.length})</Text>
                <AttachmentList items={att.items} onRemove={att.remove} />
              </View>
            ) : null}
          </ScrollView>

          {/* Step 2: upload */}
          <Button
            title={
              att.uploading
                ? 'Uploading…'
                : pending > 0
                ? `Step 2 • Upload ${pending} ${pending === 1 ? 'File' : 'Files'}`
                : 'Select a file to upload'
            }
            icon="upload"
            onPress={handleUpload}
            loading={att.uploading}
            disabled={pending === 0 || att.uploading || att.preparing}
            style={{ marginTop: spacing.sm }}
          />
        </View>
      </View>
      {att.cameraElement}
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.45)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: borderRadius.xl,
    borderTopRightRadius: borderRadius.xl,
    padding: spacing.lg,
    paddingBottom: spacing.xxl,
    maxHeight: '92%',
  },
  scroll: { flexGrow: 0, flexShrink: 1 },
  header: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: spacing.md },
  title: { ...typography.h4, color: colors.textPrimary },
  subtitle: { ...typography.caption, color: colors.textSecondary, marginTop: 2 },
  notice: {
    flexDirection: 'row',
    gap: spacing.xs,
    backgroundColor: colors.goldLight,
    borderColor: colors.goldBorder,
    borderWidth: 1,
    borderRadius: borderRadius.md,
    padding: spacing.sm,
    marginBottom: spacing.md,
  },
  noticeText: { ...typography.caption, color: colors.goldDark, flex: 1 },
  emptyText: { ...typography.caption, color: colors.textMuted, marginVertical: spacing.sm },
  errorText: { ...typography.caption, color: colors.error, marginVertical: spacing.sm },
  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderLight,
  },
  thumb: {
    width: 48,
    height: 48,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.primaryTint,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumbImage: { width: 48, height: 48 },
  docLabel: { ...typography.bodyMedium, color: colors.textPrimary },
  uploadedBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  uploadedText: { ...typography.caption, color: colors.success },
  linkBtn: { paddingHorizontal: spacing.xs, paddingVertical: spacing.xs },
  linkText: { ...typography.captionMedium, color: colors.accentBlue },
  sectionLabel: { ...typography.captionMedium, color: colors.textSecondary, marginBottom: spacing.xs },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSubtle,
  },
  chipActive: { backgroundColor: colors.primaryNavy, borderColor: colors.primaryNavy },
  chipText: { ...typography.captionMedium, color: colors.textSecondary },
  chipTextActive: { color: colors.textInverse },
  preparingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginTop: spacing.sm },
  preparingText: { ...typography.caption, color: colors.textSecondary },
  result: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    marginTop: spacing.md,
  },
  resultOk: { backgroundColor: colors.successLight, borderColor: colors.successBorder },
  resultBad: { backgroundColor: colors.errorLight, borderColor: colors.errorBorder },
  resultText: { ...typography.captionMedium, flex: 1 },
});

export default DocumentsModal;
