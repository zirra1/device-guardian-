-- Session versioning: password changes and "sign out everywhere".
-- IF NOT EXISTS: these enum values may already exist in development
-- databases that ran an earlier, discarded draft of this migration.

-- AlterEnum
ALTER TYPE "EventType" ADD VALUE IF NOT EXISTS 'PASSWORD_CHANGED';
ALTER TYPE "EventType" ADD VALUE IF NOT EXISTS 'SESSIONS_REVOKED';

-- AlterTable
ALTER TABLE "users" ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;
