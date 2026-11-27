import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

// Anchor / web3.js / gum-sdk expect Node globals (Buffer, process) in the browser.
export default defineConfig({
  plugins: [
    nodePolyfills({
      include: ['buffer', 'process', 'util', 'stream', 'events', 'crypto'],
      globals: { Buffer: true, process: true, global: true },
    }),
  ],
  server: { host: true, port: 5173 },
  build: { target: 'es2022', sourcemap: false },
});
