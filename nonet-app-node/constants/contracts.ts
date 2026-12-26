import token from "./token.json";

/** The test token this app sends. It has no real value. token/setup.ts updates token.json. */
export const CONTRACT_CONFIG = {
  RPC_URL: "https://testnet.evm.nodes.onflow.org",
  EXPLORER_URL: "https://evm-testnet.flowscan.io",
  NETWORK_NAME: "Flow testnet",
  CHAIN_ID: 545,
  CONTRACT_ADDRESS: token.address,
  TOKEN_SYMBOL: token.symbol,
};
