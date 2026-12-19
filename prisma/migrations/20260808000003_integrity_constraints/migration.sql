-- 数据完整性专项：把两条只存在于应用代码里的规则下沉成数据库约束。
-- 二者都是并发下必然失效的「先查后写」，靠应用层检查挡不住。

-- ============================================================
-- 1) 工单编号：全局唯一 → 租户内唯一
-- ============================================================
-- 编号由 TicketCounter(tenantId, dateStr) 生成，本就是租户维度的序号。
-- 声明成全局唯一后，第二个租户当月的第一张工单必然撞约束（双方都算出
-- TKT-YYYYMM-000001）—— 多租户部署下新租户根本建不出工单。
-- 实测：租户 A 建出 TKT-202608-000001 后，租户 B 建同号直接
-- "Unique constraint failed on the fields: (ticketNumber)"。
DROP INDEX IF EXISTS "Ticket_ticketNumber_key";
CREATE UNIQUE INDEX "Ticket_tenantId_ticketNumber_key"
  ON "Ticket"("tenantId", "ticketNumber");

-- ============================================================
-- 2) 告警指纹去重：加「活跃指纹」部分唯一索引
-- ============================================================
-- webhook 摄入路径是 findFirst(同指纹且未结案) → 没有就 create。
-- 读与写之间没有互斥，SIEM 告警风暴恰恰是并发场景：实测 4 条同指纹并发摄入
-- 全部走 create 分支，产生 4 条重复告警 + 4 张重复工单 —— 去重逻辑在最需要它
-- 的时候失效。
--
-- 用部分唯一索引把「同一租户同一指纹最多一条活跃告警」变成数据库不变量：
-- 已结案(RESOLVED/CLOSED/FALSE_POSITIVE)的历史告警不参与，所以同一指纹
-- 反复发生仍可留下多条历史记录。
-- 摄入侧捕获 P2002 后转走合并分支即可。

-- 先清理历史数据里已存在的重复活跃告警：同指纹只保留最新一条，
-- 其余并入它的 occurrenceCount 后标记为已关闭（不删数据）。
WITH ranked AS (
  SELECT "id", "tenantId", "fingerprint",
         ROW_NUMBER() OVER (
           PARTITION BY "tenantId", "fingerprint"
           ORDER BY "lastOccurrence" DESC NULLS LAST, "alertTime" DESC, "id" DESC
         ) AS rn
  FROM "Alert"
  WHERE "status" NOT IN ('RESOLVED', 'CLOSED', 'FALSE_POSITIVE')
),
dupes AS (SELECT "id", "tenantId", "fingerprint" FROM ranked WHERE rn > 1),
rollup AS (
  SELECT "tenantId", "fingerprint", COUNT(*)::int AS extra
  FROM dupes GROUP BY "tenantId", "fingerprint"
)
UPDATE "Alert" a
SET "occurrenceCount" = a."occurrenceCount" + r.extra
FROM rollup r, ranked k
WHERE k.rn = 1
  AND k."id" = a."id"
  AND a."tenantId" = r."tenantId"
  AND a."fingerprint" = r."fingerprint";

UPDATE "Alert"
SET "status" = 'CLOSED'
WHERE "id" IN (
  SELECT "id" FROM (
    SELECT "id",
           ROW_NUMBER() OVER (
             PARTITION BY "tenantId", "fingerprint"
             ORDER BY "lastOccurrence" DESC NULLS LAST, "alertTime" DESC, "id" DESC
           ) AS rn
    FROM "Alert"
    WHERE "status" NOT IN ('RESOLVED', 'CLOSED', 'FALSE_POSITIVE')
  ) x WHERE rn > 1
);

CREATE UNIQUE INDEX "Alert_active_fingerprint_key"
  ON "Alert"("tenantId", "fingerprint")
  WHERE "status" NOT IN ('RESOLVED', 'CLOSED', 'FALSE_POSITIVE');
