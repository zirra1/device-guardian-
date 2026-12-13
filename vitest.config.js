import "dotenv/config";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Backend tests only: laptop-agent/ and android/ have their own test runners.
    include: ["tests/**/*.test.js"],
    env: { NODE_ENV: "test", BCRYPT_ROUNDS: "10" }, // cheaper hashing keeps tests fast
  },
});
