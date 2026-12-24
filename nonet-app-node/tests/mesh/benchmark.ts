/**
 * Compares the original NONET encoding with this protocol for the same payment.
 * Run with: npm run bench:mesh
 *
 * It runs the original encoder from utils/bleUtils.ts, with the native Bluetooth
 * libraries replaced by empty stubs. The timings are a model (one frame per
 * 400 ms, frames lost at random), not measurements from real phones.
 */
import { registerHooks } from 'node:module';
import { MeshNode, MessageKind, encodePayment } from '../../lib/mesh/index.ts';
import { decodeFrame } from '../../lib/mesh/frame.ts';
import { NOW, samplePayment, seededRandom } from './helpers.ts';

registerHooks({
  resolve: (name, context, next) =>
    name.startsWith('react-native')
      ? {
          url: 'data:text/javascript,export default {};export class BleManager{};export const ScanMode={};',
          shortCircuit: true,
        }
      : next(name, context),
});
const { encodeMessageToChunks } = await import('../../utils/bleUtils.ts');

const SLOT_SECONDS = 0.4;
const TRIALS = 5000;
const payment = samplePayment();

// The same JSON that TransactionLoader.tsx builds.
const json = JSON.stringify({
  type: 'TRANSFER_WITH_AUTHORIZATION',
  contractAddress: payment.contractAddress,
  functionName: 'transferWithAuthorization',
  parameters: {
    from: payment.from,
    to: payment.to,
    value: payment.value.toString(),
    validAfter: payment.validAfter.toString(),
    validBefore: payment.validBefore.toString(),
    nonce: payment.nonce,
    signature: payment.signature,
  },
});
const oldFrames = encodeMessageToChunks(json).length;

const node = new MeshNode();
node.send(MessageKind.Payment, encodePayment(payment), NOW + 600, NOW);
const newFrames = decodeFrame(node.nextFrame(NOW)!)!.total;

/** Average seconds until every frame has arrived over one hop. */
function deliverySeconds(frames: number, loss: number): number {
  const random = seededRandom(42);
  let slots = 0;
  for (let trial = 0; trial < TRIALS; trial++) {
    const missing = new Set(Array.from({ length: frames }, (_, i) => i));
    for (let i = 0; missing.size > 0; i++, slots++) {
      if (random() >= loss) missing.delete(i % frames);
    }
  }
  return (slots / TRIALS) * SLOT_SECONDS;
}

console.log(`Payment size:  ${json.length} bytes -> ${encodePayment(payment).length} bytes`);
console.log(`Frames needed: ${oldFrames} -> ${newFrames}`);
console.log('\nAverage one-hop delivery (simulated)');
for (const loss of [0, 0.3, 0.5, 0.7]) {
  const before = deliverySeconds(oldFrames, loss).toFixed(1);
  const after = deliverySeconds(newFrames, loss).toFixed(1);
  console.log(`  ${`${loss * 100}%`.padStart(3)} loss: ${before.padStart(6)} s -> ${after.padStart(5)} s`);
}
