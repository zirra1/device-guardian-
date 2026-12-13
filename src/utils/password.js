import bcrypt from "bcrypt";
import { env } from "../config/env.js";

export const hashPassword = (plain) => bcrypt.hash(plain, env.BCRYPT_ROUNDS);
export const verifyPassword = (plain, hash) => bcrypt.compare(plain, hash);

// A real bcrypt hash of a random value, computed once at startup. When a login
// uses an email that doesn't exist, we still compare against this, so the
// response takes the same time as a wrong password. Otherwise an attacker could
// tell which emails have accounts just by timing the response.
export const DUMMY_HASH = bcrypt.hashSync(crypto.randomUUID(), env.BCRYPT_ROUNDS);
