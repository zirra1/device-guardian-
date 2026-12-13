-- CreateEnum
CREATE TYPE "AlertChannel" AS ENUM ('NTFY', 'WEBHOOK');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "alert_channel" "AlertChannel",
ADD COLUMN     "alert_url" TEXT;
