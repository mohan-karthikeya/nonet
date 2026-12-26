# Mesh protocol

Carries signed payments between phones over Bluetooth advertisements, with no
pairing and no internet. Written for this fork; it replaces the
original NONET encoding, which is kept in `tests/mesh/original-nonet.ts` only for
comparison.

**Status:** the protocol works between two real Android phones and in simulation.
The main app now uses it, but a full payment through the main app has not been
tested on phones yet.

## How the app uses it

`lib/payments/` handles the payments themselves:

- `sign.ts` creates payments and checks signatures.
- `service.ts` follows our own payments and submits other people's when this phone
  is a gateway: online, with enough test FLOW in its own wallet to pay fees.
- `flow.ts` talks to the blockchain.

| Status | Meaning |
|---|---|
| Sending | Nobody has reported submitting it |
| Reported, not verified | A phone says it was submitted, which could be false |
| Confirmed | This phone found the exact payment on the blockchain |
| Expired | The time limit passed without verification |

## Results

For the same signed payment (`npm run bench:mesh`):

| | Original NONET | This protocol |
|---|---|---|
| Payment size | 558 bytes (JSON) | 178 bytes (binary) |
| Bluetooth packets | 93 | 13 |
| One-hop delivery, no loss | 37.2 s | 5.2 s |
| One-hop delivery, 50% loss | 277.0 s | 24.4 s |

The packet counts are exact. The times come from a simple model: one packet
every 400 ms, lost at random. Real phones will differ.

### On real phones

Two Android phones, 25 December 2026. Each time covers the full round trip: the
payment out, the signature check, and a receipt back.

| Time per packet | Answered | Median | Fastest | Slowest |
|---|---|---|---|---|
| 400 ms | 10 of 10 | 10.5 s | 5.7 s | 86.3 s |
| 200 ms | 10 of 10 | 8.2 s | 5.1 s | 13.7 s |
| 100 ms | 10 of 10 | 9.8 s | 7.4 s | 18.3 s |

All 30 signatures were valid. With 10 payments per setting, the differences are
only a guide. The 86.3 s time was the first payment of the first run and is
unexplained. The original protocol has not been timed on these phones.

## What it fixes

| Problem in the original | Solution |
|---|---|
| 256 possible message IDs, so messages can get mixed up | 4-byte ID made from a hash of the content |
| Damaged or mixed messages go unnoticed | The content must match the ID, or it is dropped |
| Messages are relayed forever | Expiry time and hop limit |
| Payments sent as JSON | Fixed binary layout |
| 6 bytes of data per packet | 15 bytes, by using a 16-bit service UUID |
| No limit on stored messages | Fixed memory limits |

## Packet layout

A Bluetooth advertisement holds 31 bytes. The library adds 4 bytes around our
data and also needs a service UUID: 18 bytes for a 128-bit one, but only 4 for a
16-bit one. That leaves 23 bytes per packet.

| Bytes | Field |
|---|---|
| 0 | Version (4 bits), message kind (4 bits) |
| 1-4 | Message ID |
| 5 | Packet index |
| 6 | Total packets |
| 7 | Hops left |
| 8-22 | Data |

## Known limits

- **Receipts are not signed.** A nearby phone can fake one, so the app shows a
  payment as confirmed only after checking the blockchain itself.
- **Payments are kept in memory only.** Closing the app loses their status and
  stops sending them. A phone that already has one can still submit it.
- **Each phone stores its wallet key unencrypted**, so use testnet funds only.
- **Payments are signed, not encrypted.** Nearby phones can read them.
- **Jamming is possible.** A hostile phone can send bad packets using a real ID
  and delay delivery. It cannot change a payment, because the signature would fail.
- **Expiry relies on each phone's clock** being roughly right.
- **Android only.** iPhones cannot broadcast this kind of data.
- **The 16-bit UUID is not registered to this project.** It works on the two
  phones tested, but needs replacing before a real release.

## Commands

Needs Node 22.18 or newer. Run from `nonet-app-node`:

```bash
npm test
npm run bench:mesh
```

## Testing on two phones

`mesh-test/` is a separate app that sends 10 payments from one phone to another
and measures the time until each receipt returns. It uses a throwaway wallet and
never contacts a blockchain. GitHub Actions builds it as `mesh-test-apk`.

1. Install the APK on two Android phones, then turn on Bluetooth and Location.
2. Open it on both, allow the permissions, and keep both screens on.
3. Tap **Start 10 payments** on one phone only.
4. Repeat at 200 ms and 100 ms per packet, then tap **Share results**.
