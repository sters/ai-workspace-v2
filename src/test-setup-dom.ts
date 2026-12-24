// Loaded by test-setup.ts for the files that ask for a DOM with `// @vitest-environment happy-dom`.
import { cleanup } from "@testing-library/react";
import * as matchers from "@testing-library/jest-dom/matchers";
import { afterEach, expect } from "bun:test";

expect.extend(matchers);

// The DOM's base URL is http://localhost:3000, so a relative URL a test forgot to stub would reach the network
// and settle after the file's DOM is gone.
globalThis.fetch = Object.assign(() => Promise.reject(new Error("fetch is not stubbed in this test")), {
  preconnect: () => {},
});

afterEach(cleanup);
