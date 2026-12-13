import "dotenv/config";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    env: { NODE_ENV: "test", BCRYPT_ROUNDS: "10" }, // cheaper hashing keeps tests fast
  },
});
