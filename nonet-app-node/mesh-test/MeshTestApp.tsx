/**
 * Stand-alone app for testing the mesh protocol between two real phones.
 *
 * One phone sends payments; the other checks each signature and answers with a
 * receipt. Times are measured on the sending phone, so the clocks need not match.
 * The payments use a throwaway wallet and are never sent to a blockchain.
 */

// Must come first: ethers looks for secure random numbers as soon as it loads.
import 'react-native-get-random-values';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { getBytes, hexlify, randomBytes, solidityPackedKeccak256, verifyMessage, Wallet } from 'ethers';
import {
  MeshNode,
  MessageKind,
  decodePayment,
  decodeReceipt,
  encodePayment,
  encodeReceipt,
} from '../lib/mesh';
import type { MeshMessage, Payment } from '../lib/mesh';
import { startRadio } from '../lib/mesh/radio';
import { requestBluetoothPermissions } from '../utils/permissions';

const ROUNDS = 10;
const ROUND_TIMEOUT_MS = 60_000;
const LIFETIME_SECONDS = 600;
const SLOTS = [400, 200, 100];

const hashOf = (p: Omit<Payment, 'signature'>) =>
  getBytes(
    solidityPackedKeccak256(
      ['address', 'address', 'uint256', 'uint256', 'uint256', 'bytes32', 'address', 'uint256'],
      [p.from, p.to, p.value, p.validAfter, p.validBefore, p.nonce, p.contractAddress, p.chainId]
    )
  );

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2;
};

export default function MeshTestApp() {
  const [log, setLog] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [slot, setSlot] = useState(SLOTS[0]);
  const [framesHeard, setFramesHeard] = useState(0);
  const slotRef = useRef(SLOTS[0]);
  const nodeRef = useRef<MeshNode | null>(null);
  const pending = useRef<{ id: string; done: (ok: boolean) => void } | null>(null);

  const write = (line: string) => setLog((lines) => [line, ...lines].slice(0, 200));

  useEffect(() => {
    let stopRadio: (() => void) | null = null;
    let cancelled = false;
    let lastReceipt: string | null = null;
    let lastError = '';
    const node = new MeshNode();
    nodeRef.current = node;

    const onMessage = (message: MeshMessage) => {
      const now = Math.floor(Date.now() / 1000);
      try {
        if (message.kind === MessageKind.Payment) {
          const payment = decodePayment(message.payload);
          const valid = verifyMessage(hashOf(payment), payment.signature) === payment.from;
          write(`Received ${message.id}: signature ${valid ? 'valid' : 'INVALID'}`);
          if (!valid) return;
          // Only the newest receipt matters in this test.
          if (lastReceipt) node.stop(lastReceipt);
          const receipt = encodeReceipt({ paymentId: message.id, submitted: false });
          lastReceipt = node.send(MessageKind.Receipt, receipt, now + LIFETIME_SECONDS, now, 0).id;
        } else {
          const receipt = decodeReceipt(message.payload);
          if (receipt.paymentId === pending.current?.id) pending.current.done(true);
        }
      } catch (error) {
        write(`Error: ${String(error)}`);
      }
    };

    requestBluetoothPermissions().then((granted) => {
      if (cancelled) return;
      if (!granted) {
        write('Bluetooth permission was refused. Allow it in Android settings, then reopen.');
        return;
      }
      stopRadio = startRadio(
        node,
        {
          onFrame: () => setFramesHeard((count) => count + 1),
          onMessage,
          onError: (error) => {
            if (error !== lastError) write(`Error: ${error}`);
            lastError = error;
          },
        },
        () => slotRef.current
      );
      setReady(true);
      write('Listening. Leave this screen open on both phones.');
    });

    return () => {
      cancelled = true;
      stopRadio?.();
    };
  }, []);

  /** Sends one payment and waits for its receipt. Returns milliseconds, or null. */
  const sendOne = async (wallet: Wallet) => {
    const node = nodeRef.current!;
    const now = Math.floor(Date.now() / 1000);
    const unsigned = {
      contractAddress: '0x0000000000000000000000000000000000000000',
      chainId: 0,
      from: wallet.address,
      to: wallet.address,
      value: 500_000_000_000_000_000n,
      validAfter: 0,
      validBefore: now + LIFETIME_SECONDS,
      nonce: hexlify(randomBytes(32)),
    };
    const signature = await wallet.signMessage(hashOf(unsigned));
    const started = Date.now();
    const { id } = node.send(
      MessageKind.Payment,
      encodePayment({ ...unsigned, signature }),
      now + LIFETIME_SECONDS,
      now,
      0
    );
    const ok = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), ROUND_TIMEOUT_MS);
      pending.current = {
        id,
        done: (result) => {
          clearTimeout(timer);
          resolve(result);
        },
      };
    });
    pending.current = null;
    node.stop(id);
    return ok ? Date.now() - started : null;
  };

  const runTest = async () => {
    setRunning(true);
    const usedSlot = slotRef.current;
    write(`Starting ${ROUNDS} payments, ${usedSlot} ms per packet`);
    try {
      const wallet = new Wallet(hexlify(randomBytes(32)));
      const times: number[] = [];
      for (let round = 1; round <= ROUNDS; round++) {
        const time = await sendOne(wallet);
        if (time !== null) times.push(time);
        write(`${round}/${ROUNDS}: ${time === null ? 'no answer in 60 s' : seconds(time)}`);
      }
      const summary = times.length
        ? `median ${seconds(median(times))}, slowest ${seconds(Math.max(...times))}`
        : 'no times';
      write(`RESULT at ${usedSlot} ms: ${times.length}/${ROUNDS} answered, ${summary}`);
    } catch (error) {
      write(`Error: ${String(error)}`);
    }
    setRunning(false);
  };

  return (
    <View style={styles.screen}>
      <Text style={styles.title}>Mesh protocol test</Text>
      <Text style={styles.body}>
        Open this on both phones. Tap Start on one phone only. No real money is used.
      </Text>
      <Text style={styles.body}>Packets heard: {framesHeard}</Text>

      <Text style={styles.label}>Time per packet</Text>
      <View style={styles.row}>
        {SLOTS.map((value) => (
          <Pressable
            key={value}
            disabled={running}
            accessibilityRole="radio"
            accessibilityState={{ checked: value === slot, disabled: running }}
            style={[styles.option, value === slot && styles.selected]}
            onPress={() => {
              slotRef.current = value;
              setSlot(value);
            }}
          >
            <Text style={value === slot ? styles.selectedText : styles.body}>{value} ms</Text>
          </Pressable>
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        disabled={!ready || running}
        style={[styles.button, (!ready || running) && styles.disabled]}
        onPress={runTest}
      >
        <Text style={styles.buttonText}>{running ? 'Testing...' : `Start ${ROUNDS} payments`}</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        style={styles.option}
        onPress={() => Share.share({ message: [...log].reverse().join('\n') })}
      >
        <Text style={styles.body}>Share results</Text>
      </Pressable>

      <ScrollView style={styles.log}>
        {log.map((line, index) => (
          <Text key={log.length - index} style={styles.logLine}>{line}</Text>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 20, paddingTop: 60, paddingBottom: 40, gap: 12, backgroundColor: '#fff' },
  title: { fontSize: 24, fontWeight: '700', color: '#111' },
  body: { fontSize: 16, color: '#111' },
  label: { fontSize: 14, color: '#444' },
  row: { flexDirection: 'row', gap: 8 },
  option: { minHeight: 48, paddingHorizontal: 16, justifyContent: 'center', alignItems: 'center', borderWidth: 1, borderColor: '#767676', borderRadius: 8 },
  selected: { backgroundColor: '#111', borderColor: '#111' },
  selectedText: { fontSize: 16, color: '#fff' },
  button: { minHeight: 52, justifyContent: 'center', alignItems: 'center', borderRadius: 8, backgroundColor: '#0b5fff' },
  disabled: { backgroundColor: '#5f6b7a' },
  buttonText: { fontSize: 18, fontWeight: '600', color: '#fff' },
  log: { flex: 1 },
  logLine: { fontSize: 14, color: '#111', paddingVertical: 3 },
});
