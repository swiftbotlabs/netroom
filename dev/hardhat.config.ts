import fhevmPlugin from '@fhevm/hardhat-plugin-v3';
import hardhatToolboxViemPlugin from '@nomicfoundation/hardhat-toolbox-viem';
import { defineConfig } from 'hardhat/config';

// Only used for `hardhat node`: a local chain (31337) with Zama's cleartext FHE contracts on it.
// The contracts themselves are built and tested with Foundry in ../contracts.
export default defineConfig({
  plugins: [hardhatToolboxViemPlugin, fhevmPlugin],
  solidity: '0.8.28',
  networks: {
    // A block every half second, like BSC. Permits are refused if the last block is older than the permit.
    node: { type: 'edr-simulated', chainType: 'l1', allowBlocksWithSameTimestamp: true, mining: { auto: true, interval: 500 } },
  },
});
