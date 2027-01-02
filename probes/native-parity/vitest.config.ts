import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['probes/native-parity/*.probe.ts'], maxWorkers: 1, fileParallelism: false } });
