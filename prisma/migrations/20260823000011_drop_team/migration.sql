-- Team 与 UserGroup 是同一概念的两份建模：Team 全库只有升级链路一处读，且没有任何界面。
-- 把 Team 唯一独有的 escalationLevel 迁进 UserGroup，然后删表。

ALTER TABLE "UserGroup" ADD COLUMN "escalationLevel" INTEGER;

-- 回填：原先靠组名前缀 `l{n}-` 的命名约定，把它一次性固化成显式列
UPDATE "UserGroup" SET "escalationLevel" = 1 WHERE "name" LIKE 'l1-%';
UPDATE "UserGroup" SET "escalationLevel" = 2 WHERE "name" LIKE 'l2-%';
UPDATE "UserGroup" SET "escalationLevel" = 3 WHERE "name" LIKE 'l3-%';

CREATE INDEX "UserGroup_tenantId_escalationLevel_idx" ON "UserGroup"("tenantId", "escalationLevel");

ALTER TABLE "User" DROP COLUMN "teamIds";
ALTER TABLE "SSOConfig" DROP COLUMN "defaultTeamIds";
DROP TABLE "Team";
