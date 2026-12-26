import { defineConfig } from "vitest/config";

// Several test files start their own in-memory database at once, which is slow on a cold machine.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 60_000 } });
