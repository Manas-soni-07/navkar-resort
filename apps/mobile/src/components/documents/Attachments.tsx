/**
 * Shared "attach files" building blocks, used by the walk-in form and the documents popup.
 *
 * Staff first SELECT files (camera / gallery / PDF). Each selected file is listed with a
 * clear status - "Not uploaded yet", "Uploading…", "Uploaded" or "Failed" - and nothing is
 * sent until they press the Upload button (or Check-In, in the walk-in form).
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Image, ActivityIndicator, Alert, Keyboard } from 'react-native';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius } from '../../theme/spacing';
import { Icon } from '../common/Icon';
import { CameraCaptureModal } from './CameraCaptureModal';
import {
  pickPhoto,
  pickPdf,
  prepareCapturedPhoto,
  uploadDocument,
  DocEntityType,
  PickedFile,
} from '../../services/documentService';

export type AttachmentStatus = 'ready' | 'uploading' | 'uploaded' | 'failed';
export type AttachSource = 'camera' | 'gallery' | 'pdf';

export interface Attachment {
  key: string;
  file: PickedFile;
  docType: string;
  status: AttachmentStatus;
  error?: string;
}

export const DOC_TYPE_LABELS: Record<string, string> = {
  id_front: 'ID Front',
  id_back: 'ID Back',
  id_document: 'Other ID',
  receipt: 'Receipt',
  other: 'Other',
};

let seq = 0;

/** State + actions for a list of files waiting to be uploaded. */
export function useAttachments() {
  const [items, setItems] = useState<Attachment[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const cameraDocType = useRef('other');

  const push = (file: PickedFile, docType: string) =>
    setItems((prev) => [...prev, { key: `att-${Date.now()}-${seq++}`, file, docType, status: 'ready' }]);

  const add = useCallback(async (source: AttachSource, docType: string) => {
    // Drop focus from any text box first; otherwise Android scrolls the form back up to
    // that box when the camera/picker closes.
    Keyboard.dismiss();
    if (source === 'camera') {
      cameraDocType.current = docType;
      setCameraOpen(true);
      return;
    }
    try {
      setPreparing(true);
      const file = source === 'gallery' ? await pickPhoto() : await pickPdf();
      if (file) push(file, docType);
    } catch (e: any) {
      Alert.alert('Could Not Add File', e?.message || 'Please try again.');
    } finally {
      setPreparing(false);
    }
  }, []);

  const onCapture = useCallback(async (uri: string) => {
    setCameraOpen(false);
    try {
      setPreparing(true);
      push(await prepareCapturedPhoto(uri), cameraDocType.current);
    } catch (e: any) {
      Alert.alert('Could Not Use Photo', e?.message || 'Please take the photo again.');
    } finally {
      setPreparing(false);
    }
  }, []);

  const remove = useCallback((key: string) => setItems((prev) => prev.filter((i) => i.key !== key)), []);
  const clear = useCallback(() => setItems([]), []);

  /** Uploads every file that is not uploaded yet. Returns how many succeeded / failed. */
  const uploadAll = useCallback(
    async (entityType: DocEntityType, entityId: string, list: Attachment[] = items) => {
      let ok = 0;
      let failed = 0;
      for (const it of list) {
        if (it.status === 'uploaded') continue;
        setItems((prev) => prev.map((p) => (p.key === it.key ? { ...p, status: 'uploading', error: undefined } : p)));
        try {
          await uploadDocument(entityType, entityId, it.docType, it.file);
          ok++;
          setItems((prev) => prev.map((p) => (p.key === it.key ? { ...p, status: 'uploaded' } : p)));
        } catch (e: any) {
          failed++;
          const msg = e?.message || 'Upload failed';
          setItems((prev) => prev.map((p) => (p.key === it.key ? { ...p, status: 'failed', error: msg } : p)));
        }
      }
      return { ok, failed };
    },
    [items]
  );

  const pendingCount = items.filter((i) => i.status === 'ready' || i.status === 'failed').length;
  const uploading = items.some((i) => i.status === 'uploading');

  const cameraElement = (
    <CameraCaptureModal
      visible={cameraOpen}
      title={`Photo: ${DOC_TYPE_LABELS[cameraDocType.current] || 'Document'}`}
      onClose={() => setCameraOpen(false)}
      onCapture={onCapture}
    />
  );

  return { items, add, remove, clear, uploadAll, pendingCount, uploading, preparing, cameraElement };
}

/** Camera / Gallery / PDF buttons. */
export const AttachButtons: React.FC<{ onPick: (s: AttachSource) => void; disabled?: boolean }> = ({
  onPick,
  disabled,
}) => (
  <View style={styles.btnRow}>
    {(
      [
        ['camera', 'camera', 'Camera'],
        ['gallery', 'image', 'Gallery'],
        ['pdf', 'file-text', 'PDF'],
      ] as const
    ).map(([src, icon, label]) => (
      <TouchableOpacity
        key={src}
        style={[styles.pickBtn, disabled && { opacity: 0.5 }]}
        onPress={() => onPick(src)}
        disabled={disabled}
      >
        <Icon name={icon} size={18} color={colors.primaryNavy} />
        <Text style={styles.pickText}>{label}</Text>
      </TouchableOpacity>
    ))}
  </View>
);

const STATUS: Record<AttachmentStatus, { text: string; color: string; bg: string }> = {
  ready: { text: 'Not uploaded yet', color: colors.warning, bg: colors.warningLight },
  uploading: { text: 'Uploading…', color: colors.info, bg: colors.infoLight },
  uploaded: { text: 'Uploaded', color: colors.success, bg: colors.successLight },
  failed: { text: 'Failed - tap Upload to retry', color: colors.error, bg: colors.errorLight },
};

/** The selected files with their upload status. */
export const AttachmentList: React.FC<{ items: Attachment[]; onRemove: (key: string) => void }> = ({
  items,
  onRemove,
}) => {
  if (items.length === 0) return null;
  return (
    <View style={{ gap: spacing.xs }}>
      {items.map((it) => {
        const st = STATUS[it.status];
        const isImage = it.file.mimeType.startsWith('image/');
        return (
          <View key={it.key} style={[styles.row, { borderColor: st.color + '55' }]}>
            <View style={styles.thumb}>
              {isImage ? (
                <Image source={{ uri: it.file.uri }} style={styles.thumbImg} />
              ) : (
                <Icon name="file-text" size={22} color={colors.primaryNavy} />
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {DOC_TYPE_LABELS[it.docType] || it.docType} • {isImage ? 'Photo' : 'PDF'}
              </Text>
              <View style={[styles.badge, { backgroundColor: st.bg }]}>
                {it.status === 'uploading' ? (
                  <ActivityIndicator size="small" color={st.color} style={{ transform: [{ scale: 0.7 }] }} />
                ) : (
                  <Icon
                    name={it.status === 'uploaded' ? 'check-circle' : it.status === 'failed' ? 'alert-circle' : 'clock'}
                    size={12}
                    color={st.color}
                  />
                )}
                <Text style={[styles.badgeText, { color: st.color }]}>{st.text}</Text>
              </View>
            </View>
            {it.status === 'ready' || it.status === 'failed' ? (
              <TouchableOpacity onPress={() => onRemove(it.key)} hitSlop={10} style={styles.removeBtn}>
                <Icon name="x" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            ) : null}
          </View>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  btnRow: { flexDirection: 'row', gap: spacing.sm },
  pickBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    paddingVertical: spacing.sm + 2,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceSubtle,
  },
  pickText: { ...typography.captionMedium, color: colors.primaryNavy },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: borderRadius.md,
    borderWidth: 1,
    backgroundColor: colors.surface,
  },
  thumb: {
    width: 44,
    height: 44,
    borderRadius: borderRadius.sm,
    backgroundColor: colors.primaryTint,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  thumbImg: { width: 44, height: 44 },
  rowTitle: { ...typography.captionMedium, color: colors.textPrimary },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: borderRadius.full,
    marginTop: 3,
  },
  badgeText: { ...typography.badge },
  removeBtn: { padding: spacing.xs },
});
