-- AlterEnum
ALTER TYPE "EventType" ADD VALUE 'SIGNUP_ATTEMPT_EXISTING_EMAIL';

-- Defence in depth for duplicate emails (written by hand; Prisma's schema
-- language can't express CHECK constraints, and Prisma leaves them alone).
-- The application normalises emails before saving. This constraint makes the
-- database itself refuse anything that isn't normalised, so the UNIQUE index
-- is effectively case-insensitive even if some future code path forgets:
--   * no upper-case letters      ("Me@x.com" can't sit beside "me@x.com")
--   * no surrounding whitespace  (" me@x.com" can't either)
--   * printable ASCII only       (blocks look-alike Unicode, e.g. Cyrillic "е")
ALTER TABLE "users" ADD CONSTRAINT "users_email_normalized_check"
  CHECK (
    email = lower(email)
    AND email = btrim(email)
    AND email ~ '^[!-~]+@[!-~]+$'
  );
