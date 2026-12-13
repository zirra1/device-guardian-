import { z } from "zod";
import * as mfa from "../services/mfaService.js";

const totpCode = z.string().regex(/^\d{6}$/, "Code must be 6 digits");
const recoveryCode = z.string().min(10).max(20);

// Either a 6-digit code from the app or a recovery code, never both.
const secondFactor = {
  code: totpCode.optional(),
  recoveryCode: recoveryCode.optional(),
};
const exactlyOne = (b) => Boolean(b.code) !== Boolean(b.recoveryCode);
const oneMsg = { message: "Provide either code or recoveryCode", path: ["code"] };

const enableBody = z.object({ code: totpCode });
const verifyBody = z.object({ mfaToken: z.string().min(1), ...secondFactor }).refine(exactlyOne, oneMsg);
const disableBody = z.object({ password: z.string().min(1).max(1024), ...secondFactor }).refine(exactlyOne, oneMsg);
const regenerateBody = z.object(secondFactor).refine(exactlyOne, oneMsg);

export async function setup(req, res) {
  res.json(await mfa.setup2fa(req.user.id));
}

export async function enable(req, res) {
  const { code } = enableBody.parse(req.body);
  res.json(await mfa.enable2fa(req.user.id, code, req.ip));
}

export async function verifyLogin(req, res) {
  const body = verifyBody.parse(req.body);
  res.json(await mfa.completeLogin({ ...body, ip: req.ip }));
}

export async function disable(req, res) {
  const body = disableBody.parse(req.body);
  await mfa.disable2fa(req.user.id, body, req.ip);
  res.status(204).end();
}

export async function regenerateRecoveryCodes(req, res) {
  const body = regenerateBody.parse(req.body);
  res.json(await mfa.regenerateRecoveryCodes(req.user.id, body, req.ip));
}
