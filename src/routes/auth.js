import { Router } from "express";
import * as auth from "../controllers/authController.js";
import * as mfa from "../controllers/mfaController.js";
import { requireUser } from "../middleware/requireUser.js";
import { createLoginLimiter, createMfaLimiter, createRefreshLimiter, createSignUpLimiter } from "../middleware/rateLimit.js";

export function createAuthRouter() {
  const router = Router();
  const mfaLimiter = createMfaLimiter(); // one shared counter for every code-entry route

  router.post("/signup", createSignUpLimiter(), auth.signUp);
  router.post("/login", createLoginLimiter(), auth.logIn);
  router.post("/login/verify", mfaLimiter, mfa.verifyLogin);
  router.get("/me", requireUser, auth.me);
  router.post("/refresh", createRefreshLimiter(), auth.refresh);
  router.post("/logout", auth.logOut);
  router.post("/password", mfaLimiter, requireUser, auth.changePassword);
  router.post("/logout-all", requireUser, auth.logOutEverywhere);

  router.post("/2fa/setup", requireUser, mfa.setup);
  router.post("/2fa/enable", mfaLimiter, requireUser, mfa.enable);
  router.post("/2fa/disable", mfaLimiter, requireUser, mfa.disable);
  router.post("/2fa/recovery-codes", mfaLimiter, requireUser, mfa.regenerateRecoveryCodes);
  return router;
}
