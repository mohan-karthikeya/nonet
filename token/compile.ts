/** Compiles the token contract into token.compiled.json. Run with: npm run compile */

import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const solc = require('solc');
const FILE = 'EIPThreeDoubleZeroNine.sol';
const read = (path: string | URL) => readFileSync(path, 'utf8');

const input = {
  language: 'Solidity',
  sources: { [FILE]: { content: read(new URL(`../contracts/${FILE}`, import.meta.url)) } },
  settings: {
    evmVersion: 'paris',
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } },
  },
};
const output = JSON.parse(
  solc.compile(JSON.stringify(input), {
    import: (path: string) => ({ contents: read(require.resolve(path)) }),
  })
);
const errors = (output.errors ?? []).filter((e: { severity: string }) => e.severity === 'error');
if (errors.length > 0) throw new Error(errors.map((e: any) => e.formattedMessage).join('\n'));

const { abi, evm } = output.contracts[FILE].EIPThreeDoubleZeroNine;
writeFileSync(
  new URL('token.compiled.json', import.meta.url),
  JSON.stringify({ abi, bytecode: `0x${evm.bytecode.object}` }, null, 1) + '\n'
);
