# Your own test token

Puts a copy of the token contract on Flow testnet, so the app does not depend on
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

## Known weakness

The contract, written by the original team, remembers used payment codes (nonces)
for everyone together, not per sender. A nearby stranger can copy the code from a
payment and use it first, which blocks that payment. They cannot take the money.

## Development

`npm install`, then `npm test` runs full payments on a local blockchain.
`npm run compile` rebuilds `token.compiled.json` from `../contracts`.
