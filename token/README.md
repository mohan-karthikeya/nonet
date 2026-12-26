# Your own test token

Puts your own token contract on Flow testnet, so the app does not depend on
the original team's token. Everything here is test money with no real value.

Needs Node 24.2 or newer. Run from this folder:

1. `npm install --omit=dev`
2. `npm run wallet` creates a testnet-only wallet and prints its address. The key
   stays in `token/.env`, which Git ignores. Never send real money to it.
3. Get at least 1.5 test FLOW for that address from the
   [Flow faucet](https://faucet.flow.com/fund-account).
4. `npm run setup -- PAYING_PHONE_ADDRESS ONLINE_PHONE_ADDRESS`, using the
   addresses in each phone's WALLET tab. This creates the token, sends 100 MESH to
   the paying phone and tops the online phone up to 0.5 test FLOW for fees.
5. Commit `nonet-app-node/constants/token.json` and build the app again.

Running step 4 again is safe: it reuses the token and only tops the phones up.

## What changed from the original contract

`contracts/MeshTestToken.sol` is based on the original team's contract. Theirs keeps
one list of used payment codes (nonces) for everyone, so a nearby stranger could copy
the code from a payment, use it first, and block that payment. They could not take
the money. Here each sender has their own list, as EIP-3009 specifies.
`token.test.ts` runs this attack and checks that the payment still goes through.

## Development

`npm install`, then `npm test` runs full payments on a local blockchain.
`npm run compile` rebuilds `token.compiled.json` from `../contracts`.
