-- 启用 UserGroup 实体：把 User.assignmentGroups 里的字符串组落成实体行。
--
-- why 只落配置、不落成员：派工引擎（services/assignment.ts）、SLA 升级规则
-- （services/sla.ts）、工单的 assignmentGroup 字段全都按**组名**匹配，成员关系
-- 的真源始终是 User.assignmentGroups。再存一份 memberIds 只会漂移，所以这一列
-- 直接删掉，UserGroup 只负责组级配置（组长 / 技能 / WIP 上限 / 可派工开关）。
ALTER TABLE "UserGroup" DROP COLUMN IF EXISTS "memberIds";

-- 为每个租户现存的每个分派组补一行配置。
-- maxWip 取 0（= 不限），availableForAssignment 取 true —— 迁移后派工行为不变，
-- 组级上限要由管理员显式配置才生效。
INSERT INTO "UserGroup" ("id", "tenantId", "name", "type", "description", "createdAt", "updatedAt")
SELECT
  gen_random_uuid()::text,
  u."tenantId",
  g."name",
  'ASSIGNMENT'::"GroupType",
  '由 User.assignmentGroups 自动迁移',
  NOW(),
  NOW()
FROM "User" u
CROSS JOIN LATERAL unnest(u."assignmentGroups") AS g("name")
WHERE u."isDeleted" = false AND g."name" <> ''
GROUP BY u."tenantId", g."name"
ON CONFLICT ("tenantId", "name") DO NOTHING;
