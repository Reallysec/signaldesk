-- RST 授权取代自研 License 方案。
-- 原 "License" 表从未接进任何服务端路由(grep 0 引用),且其字段(licenseKey/
-- hardwareId/signature/publicKey/ipWhitelist)属于已废弃的自研签名机制 ——
-- 直接 DROP + CREATE 最干净,不做脆弱的逐列 ALTER。

-- 1) 删除旧表(CASCADE 一并清掉到 Tenant 的外键约束)与旧枚举类型
DROP TABLE IF EXISTS "License" CASCADE;
DROP TYPE IF EXISTS "LicenseType";
DROP TYPE IF EXISTS "LicenseStatus";

-- 2) 新的 LicenseStatus 枚举(RST 生命周期语义)
CREATE TYPE "LicenseStatus" AS ENUM ('UNKNOWN', 'ACTIVE', 'GRACE', 'EXPIRED', 'REVOKED', 'INVALID');

-- 3) RST 授权读模型(单安装单行,id 固定 'singleton')
CREATE TABLE "License" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "licenseId" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'online',
    "licenseType" TEXT,
    "expiryDate" TIMESTAMP(3),
    "fingerprint" TEXT,
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "LicenseStatus" NOT NULL DEFAULT 'UNKNOWN',
    "lastValidatedAt" TIMESTAMP(3),
    "stateJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "License_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "License_licenseId_key" ON "License"("licenseId");
CREATE INDEX "License_status_idx" ON "License"("status");
CREATE INDEX "License_expiryDate_idx" ON "License"("expiryDate");
