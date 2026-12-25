import React from 'react';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, Text, useTheme } from 'react-native-paper';
import { router, useLocalSearchParams } from 'expo-router';
import { formatUnits } from 'ethers';
import QRCode from 'react-native-qrcode-svg';
import { CONTRACT_CONFIG } from '@/constants/contracts';
import { useBle } from '@/contexts/BleContext';
import type { PaymentStatus } from '@/lib/payments/service';
import { TOKEN_DECIMALS } from '@/lib/payments/sign';

const STATUS_TEXT: Record<PaymentStatus, { icon: string; title: string; detail: string }> = {
  sending: {
    icon: '📡',
    title: 'Sending',
    detail: 'Looking for a phone with internet to submit this payment. Keep the app open.',
  },
  reported: {
    icon: '⏳',
    title: 'Reported, not verified',
    detail:
      'A phone says it submitted this payment. That could be false, so it will be checked on the blockchain when you are online.',
  },
  confirmed: {
    icon: '✅',
    title: 'Confirmed',
    detail: 'This phone found the payment on the blockchain.',
  },
  expired: {
    icon: '⌛',
    title: 'Expired',
    detail:
      'The time limit passed without this phone verifying the payment. Check your balance before paying again.',
  },
};

export default function PaymentPage(): React.JSX.Element {
  const theme = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { activity, getPayment, problem, stopSending } = useBle();
  const sent = getPayment(id);
  const goHome = () => router.replace('/(tabs)');

  if (!sent) {
    return (
      <View style={styles.content}>
        <Text>This payment is no longer in memory. Check your balance before paying again.</Text>
        <Button onPress={goHome}>Go to Home</Button>
      </View>
    );
  }

  const { payment, status, txHash, refusalReported } = sent;
  const text = STATUS_TEXT[status];
  const waiting = status === 'sending' || status === 'reported';
  const broadcasting = activity.some((item) => item.id === id && item.broadcasting);
  const explorerUrl = `${CONTRACT_CONFIG.EXPLORER_URL}/tx/${txHash}`;

  return (
    <ScrollView
      style={{ backgroundColor: theme.colors.background }}
      contentContainerStyle={styles.content}
    >
      <Text style={styles.icon}>{text.icon}</Text>
      <Text variant="headlineMedium" style={styles.centered}>
        {text.title}
      </Text>
      <Text style={styles.centered}>
        {waiting && !broadcasting
          ? 'Your phone has stopped sending this payment. A phone that already received it can still submit it until it expires.'
          : text.detail}
      </Text>

      {refusalReported && waiting && (
        <Text style={[styles.centered, { color: theme.colors.error }]}>
          A phone says the blockchain refused this payment. You may not have enough{' '}
          {CONTRACT_CONFIG.TOKEN_SYMBOL}. This report is not verified.
        </Text>
      )}
      {problem && waiting && (
        <Text style={[styles.centered, { color: theme.colors.error }]}>{problem}</Text>
      )}

      <Card>
        <Card.Content style={styles.details}>
          <Text>
            Amount: {formatUnits(payment.value, TOKEN_DECIMALS)} {CONTRACT_CONFIG.TOKEN_SYMBOL}
          </Text>
          <Text>Network: {CONTRACT_CONFIG.NETWORK_NAME}</Text>
          <Text selectable>To: {payment.to}</Text>
          <Text>Expires: {new Date(payment.validBefore * 1000).toLocaleTimeString()}</Text>
          {txHash && <Text selectable>Transaction: {txHash}</Text>}
        </Card.Content>
      </Card>

      {txHash && (
        <>
          <View style={styles.qr}>
            <QRCode value={explorerUrl} size={180} />
          </View>
          <Button mode="outlined" onPress={() => Linking.openURL(explorerUrl)}>
            View on the blockchain
          </Button>
        </>
      )}
      {waiting && broadcasting && (
        <Button mode="outlined" onPress={() => stopSending(id)}>
          Stop sending
        </Button>
      )}
      <Button mode="contained" onPress={goHome}>
        Go to Home
      </Button>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  centered: { textAlign: 'center' },
  icon: { fontSize: 56, lineHeight: 68, textAlign: 'center' },
  details: { gap: 8 },
  qr: { alignSelf: 'center', padding: 12, backgroundColor: 'white' },
});
