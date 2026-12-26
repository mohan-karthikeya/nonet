import { useNetInfo } from '@react-native-community/netinfo';
import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { CONTRACT_CONFIG } from '@/constants/contracts';
import { MeshNode } from '@/lib/mesh';
import type { MeshActivity, Payment } from '@/lib/mesh';
import { startRadio } from '@/lib/mesh/radio';
import { createFlowChain } from '@/lib/payments/flow';
import { PaymentService } from '@/lib/payments/service';
import type { SentPayment } from '@/lib/payments/service';
import { useWallet } from '@/contexts/WalletContext';
import { requestBluetoothPermissions } from '@/utils/permissions';

const REFRESH_MS = 5000;

interface BleContextType {
  hasInternet: boolean;
  /** Online, and its wallet can pay fees, so it submits payments for others. */
  isGateway: boolean;
  radioOn: boolean;
  setRadioOn: (on: boolean) => void;
  /** The latest Bluetooth problem, or null. */
  problem: string | null;
  activity: MeshActivity[];
  pay: (payment: Payment) => string;
  getPayment: (id: string) => SentPayment | undefined;
  stopSending: (id: string) => void;
}

const BleContext = createContext<BleContextType | undefined>(undefined);

const nowSeconds = () => Math.floor(Date.now() / 1000);

export const BleProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { walletData } = useWallet();
  const privateKey = walletData?.privateKey ?? null;
  const netInfo = useNetInfo();
  // isInternetReachable is null until it has been checked.
  const hasInternet = netInfo.isConnected === true && netInfo.isInternetReachable !== false;

  const [radioOn, setRadioOn] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const changed = useRef(false);

  const [{ node, chain, service }] = useState(() => {
    const node = new MeshNode();
    const chain = createFlowChain({
      rpcUrl: CONTRACT_CONFIG.RPC_URL,
      chainId: CONTRACT_CONFIG.CHAIN_ID,
      contractAddress: CONTRACT_CONFIG.CONTRACT_ADDRESS,
    });
    const service = new PaymentService(node, chain, nowSeconds, () => setVersion((n) => n + 1));
    return { node, chain, service };
  });

  useEffect(() => {
    chain.setWallet(privateKey);
    service.setOnline(hasInternet);
  }, [chain, service, privateKey, hasInternet]);

  useEffect(() => {
    const timer = setInterval(() => service.update(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [service]);

  // Packets arrive many times a second, so redraw at most twice a second.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!changed.current) return;
      changed.current = false;
      setVersion((n) => n + 1);
    }, 500);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!radioOn) return;
    let stop: (() => void) | null = null;
    let cancelled = false;

    const start = async () => {
      if (Platform.OS !== 'android') {
        setProblem('Offline payments work on Android phones only.');
        return;
      }
      const granted = await requestBluetoothPermissions();
      if (cancelled) return;
      if (!granted) {
        setProblem('Allow Bluetooth and Location in Android settings, then turn Bluetooth relay on again.');
        return;
      }
      setProblem(null);
      stop = startRadio(node, {
        onFrame: () => {
          changed.current = true;
        },
        onMessage: (message) => {
          service.handleMessage(message);
        },
        onError: setProblem,
        onRecovered: () => setProblem(null),
      });
    };
    start().catch((error) => setProblem(String(error)));

    return () => {
      cancelled = true;
      stop?.();
    };
  }, [node, service, radioOn]);

  const value = useMemo<BleContextType>(
    () => ({
      hasInternet,
      isGateway: hasInternet && chain.canSubmit,
      radioOn,
      setRadioOn,
      problem,
      activity: node.list(),
      pay: (payment) => service.pay(payment),
      getPayment: (id) => service.get(id),
      stopSending: (id) => service.stopSending(id),
    }),
    // version changes whenever the node or a payment does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasInternet, chain, radioOn, problem, node, service, version]
  );

  return <BleContext.Provider value={value}>{children}</BleContext.Provider>;
};

export const useBle = (): BleContextType => {
  const context = useContext(BleContext);
  if (context === undefined) {
    throw new Error('useBle must be used within a BleProvider');
  }
  return context;
};
