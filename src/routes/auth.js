import { Router } from "express";
import * as auth from "../controllers/authController.js";
import { requireUser } from "../middleware/requireUser.js";
import { createLoginLimiter, createSignUpLimiter } from "../middleware/rateLimit.js";

export function createAuthRouter() {
  const router = Router();
  router.post("/signup", createSignUpLimiter(), auth.signUp);
  router.post("/login", createLoginLimiter(), auth.logIn);
  router.get("/me", requireUser, auth.me);
  return router;
}
