/**
 * PaymentService: follows our own payments, and submits other people's when this
 * phone is a gateway (it is online and its wallet can pay the network fee).
 *
 * Receipts from the mesh are only hints, because anyone nearby can fake one. A
 * payment becomes "confirmed" only after this phone has checked the blockchain.
 */

import { MessageKind, decodePayment, decodeReceipt, encodePayment, encodeReceipt } from '../mesh/index.ts';
import type { MeshMessage, MeshNode, Payment } from '../mesh/index.ts';
import { isSignedBySender } from './sign.ts';

export type SubmitResult =
  | { result: 'mined'; txHash: string }
  /** The contract refuses it, for example because the sender has no tokens. */
  | { result: 'refused' }
  /** Already on the blockchain, probably through another gateway. */
  | { result: 'already-used' }
  /** Could not reach the network. Try again later. */
  | { result: 'unavailable' };

export interface Chain {
  readonly chainId: number;
  readonly contractAddress: string;
  /** Whether this phone's wallet can pay fees, as of the last refresh. */
  readonly canSubmit: boolean;
  /** Checks again whether it can. */
  refresh(): Promise<void>;
  submit(payment: Payment): Promise<SubmitResult>;
  /** Does this transaction really contain this payment? */
  check(payment: Payment, txHash: string): Promise<'confirmed' | 'mismatch' | 'not-found' | 'unavailable'>;
}

export type PaymentStatus =
  /** Broadcasting; nobody has reported submitting it. */
  | 'sending'
  /** A phone says it was submitted. Not verified. */
  | 'reported'
  /** Verified on the blockchain by this phone. */
  | 'confirmed'
  /** Too late to submit, and never verified. */
  | 'expired';

export interface SentPayment {
  id: string;
  payment: Payment;
  status: PaymentStatus;
  /** Set only once confirmed. */
  txHash?: string;
  /** A phone says the blockchain refused it. Not verified. */
  refusalReported: boolean;
}

/** Limits how many unverified transaction hashes a hostile phone can make us keep. */
const MAX_CLAIMS = 20;
/** Limits how many of other people's payments wait here to be submitted. */
const MAX_WAITING = 100;
const RECEIPT_LIFETIME = 60 * 60;

interface Tracked {
  sent: SentPayment;
  claims: Set<string>;
}

export class PaymentService {
  private readonly node: MeshNode;
  private readonly chain: Chain;
  private readonly now: () => number;
  private readonly onChange: () => void;
  private tracked = new Map<string, Tracked>();
  private toSubmit = new Map<string, Payment>();
  private online = false;
  private submitting = false;
  private checking = false;

  constructor(node: MeshNode, chain: Chain, now: () => number, onChange: () => void = () => {}) {
    this.node = node;
    this.chain = chain;
    this.now = now;
    this.onChange = onChange;
  }

  /** Starts sending a signed payment. Returns its ID. */
  pay(payment: Payment): string {
    const { id } = this.node.send(
      MessageKind.Payment, encodePayment(payment), payment.validBefore, this.now()
    );
    this.tracked.set(id, {
      sent: { id, payment, status: 'sending', refusalReported: false },
      claims: new Set(),
    });
    // If this phone is a gateway, it does not need to wait for another one.
    this.toSubmit.set(id, payment);
    this.onChange();
    this.submitWaiting().catch(() => {}); // update() tries again
    return id;
  }

  get(id: string): SentPayment | undefined {
    return this.tracked.get(id)?.sent;
  }

  /**
   * Stops broadcasting our payment. This cannot cancel it: a phone that already
   * received it can still submit it until it expires.
   */
  stopSending(id: string): void {
    this.node.stop(id);
    this.toSubmit.delete(id);
    this.onChange();
  }

  /** Call for every complete message from the mesh. */
  async handleMessage(message: MeshMessage): Promise<void> {
    try {
      if (message.kind === MessageKind.Payment) await this.handlePayment(message);
      else await this.handleReceipt(message);
    } catch {
      // Not a valid payment or receipt, so do not pass it on.
      this.node.stop(message.id);
    }
  }

  setOnline(online: boolean): Promise<void> {
    this.online = online;
    return this.update();
  }

  /** Call every few seconds: retries submissions and checks, and expires old payments. */
  async update(): Promise<void> {
    if (this.online) {
      const before = this.chain.canSubmit;
      await this.chain.refresh();
      if (this.chain.canSubmit !== before) this.onChange();
    }
    await Promise.all([this.submitWaiting(), this.checkClaims()]);
    this.expireOld();
  }

  private async handlePayment(message: MeshMessage): Promise<void> {
    const payment = decodePayment(message.payload);
    if (!isSignedBySender(payment)) throw new Error('Invalid signature');
    if (
      payment.chainId !== this.chain.chainId ||
      payment.contractAddress.toLowerCase() !== this.chain.contractAddress.toLowerCase()
    ) {
      return; // Valid, but for another token. Relay it without submitting it.
    }
    if (this.toSubmit.size >= MAX_WAITING) {
      const oldest = [...this.toSubmit.keys()].find((id) => !this.tracked.has(id));
      if (oldest) this.toSubmit.delete(oldest);
    }
    this.toSubmit.set(message.id, payment);
    await this.submitWaiting();
  }

  private async handleReceipt(message: MeshMessage): Promise<void> {
    const receipt = decodeReceipt(message.payload);
    const entry = this.tracked.get(receipt.paymentId);
    if (entry) await this.addClaim(entry, receipt.txHash);
  }

  /** Records a report that a payment was submitted, or refused if there is no hash. */
  private async addClaim(entry: Tracked, txHash?: string): Promise<void> {
    if (entry.sent.status === 'confirmed') return;
    if (!txHash) {
      this.change(entry, { refusalReported: true });
      return;
    }
    if (entry.claims.size >= MAX_CLAIMS) {
      entry.claims.delete(entry.claims.values().next().value!);
    }
    entry.claims.add(txHash);
    this.change(entry, { status: 'reported' });
    await this.checkClaims();
  }

  /** Submits one at a time, so transactions from the same fee wallet do not clash. */
  private async submitWaiting(): Promise<void> {
    if (this.submitting) return;
    this.submitting = true;
    try {
      for (const [id, payment] of this.toSubmit) {
        if (payment.validBefore <= this.now()) {
          this.toSubmit.delete(id);
          continue;
        }
        if (!this.online || !this.chain.canSubmit) continue;
        const outcome = await this.chain.submit(payment);
        if (outcome.result === 'unavailable') continue;
        this.toSubmit.delete(id);
        if (outcome.result === 'already-used') continue;
        const txHash = outcome.result === 'mined' ? outcome.txHash : undefined;
        const own = this.tracked.get(id);
        if (own) await this.addClaim(own, txHash);
        else this.sendReceipt(id, txHash);
      }
    } finally {
      this.submitting = false;
    }
  }

  private sendReceipt(paymentId: string, txHash?: string): void {
    const now = this.now();
    try {
      this.node.send(
        MessageKind.Receipt,
        encodeReceipt({ paymentId, submitted: txHash !== undefined, txHash }),
        now + RECEIPT_LIFETIME,
        now
      );
    } catch {
      // The mesh is full. The payment itself is unaffected.
    }
    this.onChange();
  }

  private async checkClaims(): Promise<void> {
    if (this.checking || !this.online) return;
    this.checking = true;
    try {
      for (const entry of this.tracked.values()) {
        for (const txHash of [...entry.claims]) {
          const result = await this.chain.check(entry.sent.payment, txHash);
          if (result === 'unavailable') return;
          if (result === 'confirmed') {
            entry.claims.clear();
            this.node.stop(entry.sent.id);
            this.change(entry, { status: 'confirmed', txHash, refusalReported: false });
            break;
          }
          // The transaction exists but is not this payment, so the receipt was false.
          if (result === 'mismatch') entry.claims.delete(txHash);
        }
        if (entry.sent.status === 'reported' && entry.claims.size === 0) {
          this.change(entry, { status: 'sending' });
        }
      }
    } finally {
      this.checking = false;
    }
  }

  private expireOld(): void {
    for (const entry of this.tracked.values()) {
      const { status, payment } = entry.sent;
      if (payment.validBefore > this.now()) continue;
      // While offline, a reported payment might still turn out to be real.
      if (status === 'sending' || (status === 'reported' && this.online)) {
        this.change(entry, { status: 'expired' });
      }
    }
  }

  private change(entry: Tracked, update: Partial<SentPayment>): void {
    entry.sent = { ...entry.sent, ...update };
    this.onChange();
  }
}
