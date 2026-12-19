-- 回填:此前从未配过证的安装被写成 INVALID,改记为 COMMUNITY。
-- 真正验签失败的安装 licenseId 非空,不动它们。
UPDATE "License"
SET "status" = 'COMMUNITY'
WHERE "status" = 'INVALID' AND "licenseId" IS NULL;
