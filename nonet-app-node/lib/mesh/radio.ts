/**
 * Connects a MeshNode to Android Bluetooth. Kept out of index.ts because it needs
 * native modules, and the tests run without a phone.
 */

import base64 from 'react-native-base64';
import BleAdvertiser from 'react-native-ble-advertiser';
import { BleManager, ScanMode } from 'react-native-ble-plx';
import type { MeshMessage } from './message.ts';
import type { MeshNode } from './node.ts';

/** Company ID 0xFFFF is reserved for testing. */
const COMPANY_ID = 0xffff;
/**
 * A 16-bit UUID (0xFFF1) in long form: Android shortens it to 2 bytes on air.
 * It is not registered to this project, so replace it before any real release.
 */
const SERVICE_UUID = '0000fff1-0000-1000-8000-00805f9b34fb';
/** The best of the three speeds measured on real phones. See README.md. */
export const DEFAULT_SLOT_MS = 200;
/** The native library sometimes never answers, so do not wait forever. */
const NATIVE_TIMEOUT_MS = 2000;

export interface RadioEvents {
  onFrame?: (frame: Uint8Array) => void;
  onMessage: (message: MeshMessage) => void;
  onError: (error: string) => void;
  /** Bluetooth is working again after an error. */
  onRecovered?: () => void;
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** The advertiser library puts its explanation in `code` and leaves `message` empty. */
const describe = (error: any) => [error?.message, error?.code].filter(Boolean).join(' ') || String(error);

function withTimeout<T>(work: Promise<T>, name: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${name} timed out`)), NATIVE_TIMEOUT_MS);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Starts scanning and broadcasting. Returns a function that stops both. */
export function startRadio(
  node: MeshNode,
  events: RadioEvents,
  getSlotMs: () => number = () => DEFAULT_SLOT_MS
): () => void {
  let running = true;
  const advertiser = BleAdvertiser as any;
  const manager = new BleManager();
  advertiser.setCompanyId(COMPANY_ID);

  const state = manager.onStateChange((bluetooth) => {
    if (bluetooth !== 'PoweredOn') {
      events.onError(bluetooth === 'PoweredOff' ? 'Bluetooth is off' : `Bluetooth: ${bluetooth}`);
      return;
    }
    events.onRecovered?.();
    manager.startDeviceScan(
      null,
      { allowDuplicates: true, scanMode: ScanMode.LowLatency },
      (error, device) => {
        if (error) events.onError(`Scan: ${error.message}`);
        if (!running || !device?.manufacturerData) return;
        const text = base64.decode(device.manufacturerData);
        const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0));
        if (bytes[0] !== 0xff || bytes[1] !== 0xff) return;
        const frame = bytes.slice(2);
        events.onFrame?.(frame);
        const message = node.receive(frame, nowSeconds());
        if (message) events.onMessage(message);
      }
    );
  }, true);

  const broadcastLoop = async () => {
    let broadcasting = false;
    let failed = false;
    while (running) {
      try {
        const frame = node.nextFrame(nowSeconds());
        if (broadcasting) {
          await withTimeout(advertiser.stopBroadcast(), 'Stopping a broadcast');
          broadcasting = false;
        }
        if (frame && running) {
          broadcasting = true;
          await withTimeout(
            advertiser.broadcast(SERVICE_UUID, Array.from(frame), {
              connectable: false,
              includeDeviceName: false,
              includeTxPowerLevel: false,
              advertiseMode: advertiser.ADVERTISE_MODE_LOW_LATENCY,
              txPowerLevel: advertiser.ADVERTISE_TX_POWER_HIGH,
            }),
            'Starting a broadcast'
          );
          if (failed) events.onRecovered?.();
          failed = false;
        }
      } catch (error) {
        failed = true;
        events.onError(`Broadcast: ${describe(error)}`);
      }
      await wait(getSlotMs());
    }
    advertiser.stopBroadcast().catch(() => {});
  };
  broadcastLoop();

  return () => {
    running = false;
    state.remove();
    manager.stopDeviceScan();
    manager.destroy();
  };
}
