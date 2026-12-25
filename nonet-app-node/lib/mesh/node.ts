/**
 * MeshNode: one phone's view of the mesh.
 *
 * It does no Bluetooth itself. The app passes in frames it hears and asks for
 * the next frame to broadcast, so all of this can be tested without a phone.
 * All times are Unix seconds.
 */

import { decodeFrame } from './frame.ts';
import type { MessageKind } from './frame.ts';
import { createMessage, frameCount, fromParts, toFrames } from './message.ts';
import type { MeshMessage } from './message.ts';

export const DEFAULT_HOPS = 4;
/** Drop a half-received message after this long without a new frame. */
export const PARTIAL_TIMEOUT = 60;
/** Refuse messages that claim to live longer than this. */
export const MAX_LIFETIME = 2 * 60 * 60;
/** Memory limits, so a hostile phone cannot fill the device. */
export const MAX_PARTIALS = 64;
export const MAX_MESSAGES = 64;

interface PartialMessage {
  kind: MessageKind;
  parts: (Uint8Array | undefined)[];
  received: number;
  hopsLeft: number;
  updatedAt: number;
}

interface Stored {
  message: MeshMessage;
  /** Hops left on the copies we heard, or null for messages we created. */
  heardHops: number | null;
  /** Empty when we should not broadcast this message. */
  frames: Uint8Array[];
  nextFrame: number;
}

export interface MeshActivity {
  id: string;
  kind: MessageKind;
  received: number;
  total: number;
  broadcasting: boolean;
}

export class MeshNode {
  private partials = new Map<string, PartialMessage>();
  private stored = new Map<string, Stored>();

  /** Creates a message and starts broadcasting it. */
  send(
    kind: MessageKind,
    payload: Uint8Array,
    expiresAt: number,
    now: number,
    hops: number = DEFAULT_HOPS
  ): MeshMessage {
    this.removeExpired(now);
    if (expiresAt <= now) throw new Error('Message has already expired');
    if (expiresAt - now > MAX_LIFETIME) throw new Error('Expiry is too far away');

    const message = createMessage(kind, payload, expiresAt);
    if (!this.stored.has(message.id) && this.stored.size >= MAX_MESSAGES) {
      throw new Error('Too many active messages');
    }
    this.partials.delete(message.id);
    this.stored.set(message.id, {
      message,
      heardHops: null,
      frames: toFrames(message, hops),
      nextFrame: 0,
    });
    return message;
  }

  /** Handles one received frame. Returns a message the first time it is complete. */
  receive(bytes: Uint8Array, now: number): MeshMessage | null {
    this.removeExpired(now);
    const frame = decodeFrame(bytes);
    if (!frame) return null;

    const known = this.stored.get(frame.id);
    if (known) {
      // Heard again by a shorter route: relay it with the larger hop allowance.
      if (known.heardHops !== null && frame.hopsLeft > known.heardHops) {
        known.heardHops = frame.hopsLeft;
        known.frames = toFrames(known.message, frame.hopsLeft - 1);
      }
      return null;
    }

    let partial = this.partials.get(frame.id);
    if (!partial) {
      if (this.partials.size >= MAX_PARTIALS) this.dropOldestPartial();
      partial = {
        kind: frame.kind,
        parts: new Array(frame.total).fill(undefined),
        received: 0,
        hopsLeft: frame.hopsLeft,
        updatedAt: now,
      };
      this.partials.set(frame.id, partial);
    }
    if (partial.kind !== frame.kind || partial.parts.length !== frame.total) return null;
    partial.hopsLeft = Math.max(partial.hopsLeft, frame.hopsLeft);
    if (partial.parts[frame.index]) return null;

    partial.parts[frame.index] = frame.data;
    partial.received++;
    partial.updatedAt = now;
    if (partial.received < frame.total) return null;

    this.partials.delete(frame.id);
    const message = fromParts(frame.id, frame.kind, partial.parts as Uint8Array[]);
    // A mismatch means a damaged or mixed-up message: start collecting again.
    if (!message) return null;
    if (message.expiresAt <= now || message.expiresAt - now > MAX_LIFETIME) return null;
    if (this.stored.size >= MAX_MESSAGES) return null;

    this.stored.set(message.id, {
      message,
      heardHops: partial.hopsLeft,
      frames: partial.hopsLeft > 0 ? toFrames(message, partial.hopsLeft - 1) : [],
      nextFrame: 0,
    });
    return message;
  }

  /** The next frame to broadcast, taking turns between messages, or null if idle. */
  nextFrame(now: number): Uint8Array | null {
    this.removeExpired(now);
    for (const [id, entry] of this.stored) {
      if (entry.frames.length === 0) continue;
      const frame = entry.frames[entry.nextFrame];
      entry.nextFrame = (entry.nextFrame + 1) % entry.frames.length;
      // Move to the back of the queue so other messages get a turn.
      this.stored.delete(id);
      this.stored.set(id, entry);
      return frame;
    }
    return null;
  }

  /** Stops broadcasting a message but remembers it, so copies are still ignored. */
  stop(id: string): void {
    const entry = this.stored.get(id);
    if (!entry) return;
    entry.frames = [];
    entry.heardHops = null;
  }

  /** Everything this phone is holding, for display. */
  list(): MeshActivity[] {
    return [
      ...[...this.partials].map(([id, partial]) => ({
        id,
        kind: partial.kind,
        received: partial.received,
        total: partial.parts.length,
        broadcasting: false,
      })),
      ...[...this.stored.values()].map(({ message, frames }) => {
        const total = frameCount(message);
        return {
          id: message.id,
          kind: message.kind,
          received: total,
          total,
          broadcasting: frames.length > 0,
        };
      }),
    ].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** How much of an incoming message has arrived, for progress bars. */
  progress(id: string): { received: number; total: number } | null {
    const partial = this.partials.get(id);
    return partial ? { received: partial.received, total: partial.parts.length } : null;
  }

  private removeExpired(now: number): void {
    for (const [id, entry] of this.stored) {
      if (entry.message.expiresAt <= now) this.stored.delete(id);
    }
    for (const [id, partial] of this.partials) {
      if (now - partial.updatedAt > PARTIAL_TIMEOUT) this.partials.delete(id);
    }
  }

  private dropOldestPartial(): void {
    let oldest: string | null = null;
    let oldestTime = Infinity;
    for (const [id, partial] of this.partials) {
      if (partial.updatedAt < oldestTime) {
        oldest = id;
        oldestTime = partial.updatedAt;
      }
    }
    if (oldest) this.partials.delete(oldest);
  }
}
