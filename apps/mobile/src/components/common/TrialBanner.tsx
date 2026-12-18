/**
 * Demo / trial accounts only: when access ends. Renders nothing for a permanent account.
 * The server enforces the end time; this is just so the person using the demo knows it.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors } from '../../theme/colors';
import { useHotel } from '../../hooks/useHotel';
import { Icon } from './Icon';

function formatEnd(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const TrialBanner: React.FC = () => {
  const { currentUser } = useHotel();
  const ends = currentUser?.trialEndsAt;
  if (!ends) return null;
  return (
    <View style={styles.banner} accessibilityRole="text">
      <Icon name="clock" size={14} color={colors.warning} />
      <Text style={styles.text}>Demo account · access ends {formatEnd(ends)}</Text>
    </View>
  );
};

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.warningLight,
    borderColor: colors.warningBorder,
    borderWidth: 1,
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  text: {
    marginLeft: 8,
    color: colors.warning,
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
});
