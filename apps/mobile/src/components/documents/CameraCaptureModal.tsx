/**
 * In-app camera for photographing ID proofs and receipts.
 *
 * Why not the phone's camera app (ImagePicker.launchCameraAsync)? Opening the system camera
 * sends Guest Book to the background, and on phones with little free memory Android kills it
 * while the camera is open - so after taking the photo the app "restarts" and the photo and
 * the form are lost. Keeping the camera inside our own screen avoids that completely.
 */
import React, { useEffect, useRef, useState } from 'react';
import { View, Text, Modal, StyleSheet, TouchableOpacity, ActivityIndicator, Image, Linking } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { colors } from '../../theme/colors';
import { typography } from '../../theme/typography';
import { spacing, borderRadius } from '../../theme/spacing';
import { Icon } from '../common/Icon';

interface Props {
  visible: boolean;
  title?: string;
  onClose: () => void;
  /** Called with the local file URI of the accepted photo. */
  onCapture: (uri: string) => void;
}

/** Largest picture size up to ~2560px on the long side: sharp enough for ID text, light on memory. */
function pickPictureSize(sizes: string[]): string | undefined {
  const parsed = sizes
    .map((s) => {
      const [w, h] = s.split('x').map(Number);
      return { s, w, h, long: Math.max(w, h) };
    })
    .filter((x) => x.w > 0 && x.h > 0 && x.long <= 2560)
    .sort((a, b) => b.w * b.h - a.w * a.h);
  return parsed[0]?.s;
}

export const CameraCaptureModal: React.FC<Props> = ({ visible, title, onClose, onCapture }) => {
  const cameraRef = useRef<CameraView>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [torch, setTorch] = useState(false);
  const [pictureSize, setPictureSize] = useState<string | undefined>();
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setPreview(null);
    setError(null);
    setReady(false);
    setTorch(false);
    if (permission && !permission.granted && permission.canAskAgain) requestPermission();
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleReady = async () => {
    setReady(true);
    if (pictureSize) return;
    try {
      const sizes = await cameraRef.current?.getAvailablePictureSizesAsync();
      const best = sizes ? pickPictureSize(sizes) : undefined;
      if (best) setPictureSize(best);
    } catch {
      // keep the camera default
    }
  };

  const handleShoot = async () => {
    if (!cameraRef.current || busy) return;
    setBusy(true);
    setError(null);
    try {
      const pic = await cameraRef.current.takePictureAsync({ quality: 0.7, exif: false, base64: false });
      if (pic?.uri) setPreview(pic.uri);
      else setError('Could not take the photo. Please try again.');
    } catch (e: any) {
      setError(e?.message || 'Could not take the photo. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleUse = () => {
    if (!preview) return;
    const uri = preview;
    setPreview(null);
    onCapture(uri);
  };

  const renderBody = () => {
    if (!permission) {
      return <ActivityIndicator color="#FFFFFF" style={{ flex: 1 }} />;
    }
    if (!permission.granted) {
      return (
        <View style={styles.center}>
          <Icon name="camera" size={40} color="#FFFFFF" />
          <Text style={styles.permText}>Guest Book needs camera access to photograph the document.</Text>
          <TouchableOpacity
            style={styles.permBtn}
            onPress={() => (permission.canAskAgain ? requestPermission() : Linking.openSettings())}
          >
            <Text style={styles.permBtnText}>{permission.canAskAgain ? 'Allow Camera' : 'Open Settings'}</Text>
          </TouchableOpacity>
        </View>
      );
    }
    if (preview) {
      return (
        <>
          <Image source={{ uri: preview }} style={styles.preview} resizeMode="contain" />
          <View style={styles.bottomBar}>
            <TouchableOpacity style={styles.secondaryBtn} onPress={() => setPreview(null)}>
              <Icon name="rotate-ccw" size={18} color="#FFFFFF" />
              <Text style={styles.secondaryText}>Retake</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.useBtn} onPress={handleUse}>
              <Icon name="check" size={18} color="#FFFFFF" />
              <Text style={styles.useText}>Use Photo</Text>
            </TouchableOpacity>
          </View>
        </>
      );
    }
    return (
      <>
        <CameraView
          ref={cameraRef}
          style={styles.camera}
          facing="back"
          enableTorch={torch}
          pictureSize={pictureSize}
          animateShutter
          onCameraReady={handleReady}
          onMountError={(e) => setError(e?.message || 'Camera could not start.')}
        />
        <View style={styles.guide} pointerEvents="none">
          <Text style={styles.guideText}>Fit the whole document inside the frame</Text>
        </View>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        <View style={styles.bottomBar}>
          <TouchableOpacity style={styles.roundBtn} onPress={() => setTorch((t) => !t)}>
            <Icon name={torch ? 'zap' : 'zap-off'} size={22} color="#FFFFFF" />
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.shutter, (!ready || busy) && { opacity: 0.5 }]}
            onPress={handleShoot}
            disabled={!ready || busy}
          >
            {busy ? <ActivityIndicator color={colors.primaryNavy} /> : <View style={styles.shutterInner} />}
          </TouchableOpacity>
          <View style={styles.roundBtnPlaceholder} />
        </View>
      </>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.root}>
        <View style={styles.topBar}>
          <TouchableOpacity onPress={onClose} hitSlop={12} style={styles.closeBtn}>
            <Icon name="x" size={24} color="#FFFFFF" />
          </TouchableOpacity>
          <Text style={styles.topTitle} numberOfLines={1}>
            {preview ? 'Check the photo' : title || 'Take Photo'}
          </Text>
          <View style={{ width: 36 }} />
        </View>
        {visible ? renderBody() : null}
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.huge,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
  },
  closeBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  topTitle: { ...typography.bodySemiBold, color: '#FFFFFF', flex: 1, textAlign: 'center' },
  camera: { flex: 1 },
  preview: { flex: 1, backgroundColor: '#000000' },
  guide: { position: 'absolute', top: 110, left: 0, right: 0, alignItems: 'center' },
  guideText: {
    ...typography.caption,
    color: '#FFFFFF',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: borderRadius.full,
  },
  errorText: { ...typography.caption, color: '#FCA5A5', textAlign: 'center', paddingVertical: spacing.xs },
  bottomBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: spacing.xl,
    paddingBottom: spacing.huge,
    backgroundColor: '#000000',
  },
  shutter: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 4,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
  },
  shutterInner: { width: 56, height: 56, borderRadius: 28, backgroundColor: '#FFFFFF' },
  roundBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  roundBtnPlaceholder: { width: 48, height: 48 },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.full,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.6)',
  },
  secondaryText: { ...typography.bodySemiBold, color: '#FFFFFF' },
  useBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.full,
    backgroundColor: colors.success,
  },
  useText: { ...typography.bodySemiBold, color: '#FFFFFF' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, gap: spacing.lg },
  permText: { ...typography.body, color: '#FFFFFF', textAlign: 'center' },
  permBtn: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderRadius: borderRadius.full,
  },
  permBtnText: { ...typography.bodySemiBold, color: colors.primaryNavy },
});

export default CameraCaptureModal;
