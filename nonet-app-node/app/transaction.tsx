import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Card, Surface, Text, TextInput, useTheme } from 'react-native-paper';
import { router, useLocalSearchParams } from 'expo-router';
import { Wallet } from 'ethers';
import { CONTRACT_CONFIG } from '@/constants/contracts';
import { useBle } from '@/contexts/BleContext';
import { useWallet } from '@/contexts/WalletContext';
import { createPayment } from '@/lib/payments/sign';

export default function TransactionPage(): React.JSX.Element {
  const { toAddress } = useLocalSearchParams<{ toAddress: string }>();
  const { userWalletAddress, walletData, isLoggedIn } = useWallet();
  const { pay } = useBle();
  const theme = useTheme();
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);

  const handleSend = async () => {
    if (!walletData) {
      Alert.alert('Error', 'Please create a wallet first');
      return;
    }
    setSending(true);
    try {
      const payment = await createPayment(
        new Wallet(walletData.privateKey),
        {
          to: toAddress ?? '',
          amount: amount.trim(),
          contractAddress: CONTRACT_CONFIG.CONTRACT_ADDRESS,
          chainId: CONTRACT_CONFIG.CHAIN_ID,
        },
        Math.floor(Date.now() / 1000)
      );
      const id = pay(payment);
      router.replace({ pathname: '/payment', params: { id } });
    } catch (error) {
      setSending(false);
      // ethers puts the readable part in shortMessage.
      const { shortMessage, message } = error as { shortMessage?: string; message?: string };
      Alert.alert('Payment not sent', shortMessage ?? message ?? 'Unknown error');
    }
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.colors.background }]}
    >
      <View style={styles.content}>
        <Text
          variant="headlineMedium"
          style={[styles.title, { color: theme.colors.onBackground }]}
        >
          Send Transaction
        </Text>

        {/* From Address */}
        <Card style={styles.card}>
          <Card.Content>
            <Text variant="labelLarge" style={styles.label}>
              From (Your Wallet)
            </Text>
            <Surface style={styles.addressSurface} elevation={1}>
              <Text variant="bodyMedium" style={styles.addressText}>
                {userWalletAddress
                  ? `${userWalletAddress.slice(
                      0,
                      6
                    )}...${userWalletAddress.slice(-4)}`
                  : 'No wallet connected'}
              </Text>
            </Surface>
          </Card.Content>
        </Card>

        {/* To Address */}
        <Card style={styles.card}>
          <Card.Content>
            <Text variant="labelLarge" style={styles.label}>
              To (Recipient)
            </Text>
            <Surface style={styles.addressSurface} elevation={1}>
              <Text variant="bodyMedium" style={styles.addressText}>
                {toAddress
                  ? `${toAddress.slice(0, 6)}...${toAddress.slice(-4)}`
                  : 'No address'}
              </Text>
            </Surface>
          </Card.Content>
        </Card>

        {/* Network */}
        <Card style={styles.card}>
          <Card.Content>
            <Text variant="labelLarge" style={styles.label}>
              Network
            </Text>
            <Text variant="bodyMedium">
              {CONTRACT_CONFIG.NETWORK_NAME} ({CONTRACT_CONFIG.TOKEN_SYMBOL} test tokens, no real value)
            </Text>
          </Card.Content>
        </Card>

        {/* Amount Input */}
        <Card style={styles.card}>
          <Card.Content>
            <Text variant="labelLarge" style={styles.label}>
              Amount
            </Text>
            <View style={styles.amountContainer}>
              <TextInput
                style={styles.amountInput}
                value={amount}
                onChangeText={setAmount}
                placeholder="0.00"
                keyboardType="decimal-pad"
                mode="outlined"
                right={<TextInput.Affix text={CONTRACT_CONFIG.TOKEN_SYMBOL} />}
              />
            </View>
          </Card.Content>
        </Card>

        {/* Submit Button */}
        <Button
          mode="contained"
          onPress={handleSend}
          disabled={!isLoggedIn || !amount || sending}
          loading={sending}
          style={styles.submitButton}
          contentStyle={styles.submitButtonContent}
        >
          Send Transaction
        </Button>

        {/* Cancel Button */}
        <Button
          mode="text"
          onPress={() => router.back()}
          style={styles.cancelButton}
        >
          Cancel
        </Button>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
  },
  title: {
    textAlign: 'center',
    marginBottom: 24,
    marginTop: 16,
  },
  card: {
    marginBottom: 16,
  },
  label: {
    marginBottom: 8,
    textTransform: 'uppercase',
  },
  addressSurface: {
    padding: 12,
    borderRadius: 8,
  },
  addressText: {
    fontFamily: 'monospace',
  },
  amountContainer: {
    marginTop: 8,
  },
  amountInput: {
    fontSize: 18,
  },
  submitButton: {
    marginTop: 24,
    marginBottom: 8,
  },
  submitButtonContent: {
    paddingVertical: 8,
  },
  cancelButton: {
    marginBottom: 16,
  },
});
