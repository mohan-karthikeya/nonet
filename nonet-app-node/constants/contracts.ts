/** NET, the test token this app sends. It has no real value. */
export const CONTRACT_CONFIG = {
  RPC_URL: "https://testnet.evm.nodes.onflow.org",
  EXPLORER_URL: "https://evm-testnet.flowscan.io",
  NETWORK_NAME: "Flow testnet",
  CHAIN_ID: 545,
  CONTRACT_ADDRESS: "0xc7a5Fd47Bc5725600E03124263056C897fb96b6c",
  TOKEN_SYMBOL: "NET",
  // Testnet-only relayer wallet, set in .env. EXPO_PUBLIC_ values are bundled into
  // the app, so never use a wallet that holds real funds.
  RELAYER_PRIVATE_KEY: process.env.EXPO_PUBLIC_RELAYER_PRIVATE_KEY ?? "",
};
