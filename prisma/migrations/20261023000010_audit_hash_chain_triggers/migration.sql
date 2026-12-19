-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 审计日志防篡改（哈希链）第 3 步：表、函数、约束、触发器。第 1、2 步（加列、建唯一索引）见
-- 20261022000004 与 20261023000008，本文件依赖二者先完成。
-- 全部写成幂等（IF NOT EXISTS / CREATE OR REPLACE / 已存在则跳过）：应用过旧版 1.2.0 迁移的库
-- （那时 0004 一次建好了这些对象）重跑本文件不改变任何东西。
--
-- 审计日志防篡改：每租户一条哈希链 + 只追加 + 保留期锚点（PCI DSS 10.3 / 10.5）
--
-- 三步都必须秒级完成、耗时与存量审计行数无关：迁移若长时间持有 AuditLog 的排他锁，整站审计读写
-- 全部卡住。所以本文件只做元数据级变更：
--   - 建函数与触发器、建空表；
--   - 约束一律 NOT VALID（不扫存量），等后台回填完成后再 VALIDATE；
--   - 要扫表的唯一索引在第 2 步 CONCURRENTLY 建；userId 外键改 RESTRICT 要锁 "User"，
--     在 20261023000009 单独一个短事务里做。
-- 事务语义：prisma migrate deploy 把整份文件作为一条多语句查询发送，PostgreSQL 以隐式事务执行，
-- 任一语句失败整体回滚（已实测）；失败后的 P3009 恢复步骤见 docs/design-ai-soc-automation.md §8.4。
-- 存量记录由应用启动后的后台任务分批入链（server/services/audit-chain.ts runAuditBackfill），
-- 每批一个短事务，可中断、可续跑、多实例安全。
--
-- 链结构（细节见 server/lib/audit-chain.ts）：
--   seq / prevHash / hash 由库内计算，hash = SHA-256(canonical(row) || prevHash)。
--   每个租户的链分两段，按 seq 升序首尾相接：
--     存量段：迁移前已存在的 L 条记录，按 createdAt + id 排序，seq = -L .. -1，第一条 prevHash 为 64 个 '0'；
--     新段：  迁移后写入的记录，seq = 1, 2, 3 ...，第一条 prevHash 同样为 64 个 '0'。
--   why 两段：迁移时不知道存量链尾 hash（要等回填算完），新写入又不能等，所以新段从创世值
--   自成一条。回填完成时库函数在同一事务里往新段写一条「存量入链完成」审计，其中带存量段
--   的 L 与链尾 hash；这条记录本身在哈希链里，校验在 -1 → 1 衔接处拿它比对，不依赖可变的状态列。
--
-- 防篡改边界（对「能执行普通 DML 的账号」）：
--   - AuditLog：拒绝 UPDATE / DELETE / TRUNCATE。UPDATE 唯一例外是回填封存：必须正好是游标之后的
--     下一条存量行、正好是下一个 seq、prevHash 正好是游标 hash，且业务字段不变、hash 正确。
--   - AuditChainAnchor：只追加；该租户还有未入链行时不许写锚点。
--   - AuditChainState：禁止删除；L / 链尾 / 完成标记只能写一次且必须与实际数据一致；
--     游标只能由封存触发器逐条推进；检查点只能前进、且必须指向真实存在的链位置。
--   最小权限部署下（应用账号只有 SELECT/INSERT + 下面几个 SECURITY DEFINER 函数的 EXECUTE），
--   应用账号根本无法 UPDATE/DELETE 这些表；上述触发器是对 owner 级账号的第二道防线。

-- ---------------------------------------------------------------------------
-- 1. 新表
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public."AuditChainAnchor" (
    "id" TEXT NOT NULL DEFAULT pg_catalog.gen_random_uuid()::text,
    "tenantId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "cutoff" TIMESTAMP(3) NOT NULL,
    "deletedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditChainAnchor_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AuditChainAnchor_tenantId_seq_key" ON public."AuditChainAnchor"("tenantId", "seq");

-- 每租户的链状态：存量回填进度 + 每日增量校验的检查点。
-- 迁移后新建的租户没有存量，不需要行（缺行 = 无存量 = 回填已完成）。
-- 租户表很小（与审计行数无关）：迁移时已存在的租户都可能有存量，登记待回填
-- 表已存在 = 应用过旧版 0004：那时已登记过，之后新建的租户按设计不该有行，不能再插。
DO $$
BEGIN
  IF pg_catalog.to_regclass('public."AuditChainState"') IS NULL THEN
    CREATE TABLE public."AuditChainState" (
        "tenantId" TEXT NOT NULL,
        "legacyCount" INTEGER,
        "legacyDone" INTEGER NOT NULL DEFAULT 0,
        "cursorCreatedAt" TIMESTAMP(3),
        "cursorId" TEXT,
        "cursorHash" TEXT,
        "legacyTailHash" TEXT,
        "backfillStartedAt" TIMESTAMP(3),
        "backfillCompletedAt" TIMESTAMP(3),
        "checkpointSeq" INTEGER,
        "checkpointHash" TEXT,
        "checkpointAt" TIMESTAMP(3),
        "lastFullVerifyAt" TIMESTAMP(3),
        "retentionFloorDays" INTEGER,
        "retentionFloorPendingDays" INTEGER,
        "retentionFloorPendingAt" TIMESTAMP(3),
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
        CONSTRAINT "AuditChainState_pkey" PRIMARY KEY ("tenantId")
    );
    INSERT INTO public."AuditChainState" ("tenantId") SELECT "id" FROM public."Tenant";
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. 哈希与入链
-- ---------------------------------------------------------------------------

-- 每租户一把事务级 advisory lock，插入触发器独占使用
CREATE OR REPLACE FUNCTION public.audit_chain_lock_key(p_tenant TEXT) RETURNS BIGINT
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.hashtextextended(pg_catalog.textcat('audit_chain:'::text, p_tenant::text), 0::bigint)
$$;

-- 规范化序列化（v1）。改动字段集合或格式等于换了一种哈希算法：
-- 只能新增 v2 并按 v 分派，不能原地改 v1，否则所有历史记录都会校验失败。
CREATE OR REPLACE FUNCTION public.audit_log_canonical(r public."AuditLog") RETURNS TEXT
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.jsonb_build_object(
    'v', 1,
    'id', r."id",
    'tenantId', r."tenantId",
    'seq', r."seq",
    'createdAt', pg_catalog.to_char(r."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'::text),
    'userId', r."userId",
    'userName', r."userName",
    'type', r."type",
    'action', r."action",
    'description', r."description",
    'severity', r."severity"::text,
    'resourceType', r."resourceType",
    'resourceId', r."resourceId",
    'resourceName', r."resourceName",
    'before', r."before",
    'after', r."after",
    'ipAddress', r."ipAddress",
    'userAgent', r."userAgent",
    'method', r."method",
    'path', r."path",
    'statusCode', r."statusCode",
    'duration', r."duration",
    'success', r."success",
    'errorMessage', r."errorMessage",
    'metadata', r."metadata"
  )::text
$$;

-- hash = SHA-256(规范化序列化 || prevHash)，十六进制小写
CREATE OR REPLACE FUNCTION public.audit_log_compute_hash(r public."AuditLog") RETURNS TEXT
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.textcat(public.audit_log_canonical(r), r."prevHash"::text), 'UTF8'::name)), 'hex'::text)
$$;

-- 新写入入链（新段，seq >= 1）。
-- 并发：先拿本租户的事务级 advisory lock 再读链尾，锁持有到插入所在事务提交。
-- READ COMMITTED 下 plpgsql 每条语句取新快照，拿到锁之后读到的一定是上一个持锁者
-- 已提交的链尾 —— 多实例、多 worker 同时写同一租户也不会分叉或撞 seq；
-- (tenantId, seq) 唯一索引再兜一层底。同一条 INSERT 写多行（createMany）时，行级
-- BEFORE 触发器能看到本语句先处理的行，链照样连续。只看 seq > 0：存量段由回填维护。
CREATE OR REPLACE FUNCTION public.audit_log_chain_before_insert() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  last_seq INTEGER;
  last_hash TEXT;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(public.audit_chain_lock_key(NEW."tenantId"));

  SELECT "seq", "hash" INTO last_seq, last_hash
    FROM public."AuditLog"
   WHERE "tenantId" = NEW."tenantId" AND "seq" > 0
   ORDER BY "seq" DESC
   LIMIT 1;

  -- 保留期清理可能把新段删光，此时链尾在锚点上
  IF last_seq IS NULL THEN
    SELECT "seq", "hash" INTO last_seq, last_hash
      FROM public."AuditChainAnchor"
     WHERE "tenantId" = NEW."tenantId" AND "seq" > 0
     ORDER BY "seq" DESC
     LIMIT 1;
  END IF;

  NEW."seq" := COALESCE(last_seq, 0) + 1;
  NEW."prevHash" := COALESCE(last_hash, pg_catalog.repeat('0'::text, 64::integer));
  -- 先按列精度取整再算哈希，保证哈希里的时间与落库的时间逐毫秒一致
  NEW."createdAt" := NEW."createdAt"::timestamp(3);
  IF NEW."metadata" IS NULL THEN
    NEW."metadata" := '{}'::jsonb;
  END IF;
  NEW."hash" := public.audit_log_compute_hash(NEW);
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. 守卫触发器
-- ---------------------------------------------------------------------------

-- 拒绝 UPDATE。唯一例外：回填封存一条存量行，且必须与「游标给出的下一步」逐项一致：
--   * 行本身尚未入链，业务字段一个不动，写入的 hash 与内容一致；
--   * 该租户回填已初始化且未完成；
--   * seq 正好是下一个号（legacyDone - L），prevHash 正好是游标 hash；
--   * 这一行正好是游标之后、按 (createdAt, id) 的下一条未入链行（不能跳着封、不能乱序封）。
-- 通过后由本触发器把游标推进到这一行（状态表的游标列只认这条路径，见 audit_state_guard）。
-- why 这么严：只校验「hash 正确」的话，能执行 UPDATE 的人可以自己挑顺序、挑 seq 封存，
-- 再配合锚点删掉不想要的存量行，伪造出一段能通过校验的负数段。
CREATE OR REPLACE FUNCTION public.audit_log_guard_update() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  st public."AuditChainState";
BEGIN
  IF OLD."hash" IS NULL AND OLD."seq" IS NULL
     AND NEW."hash" IS NOT NULL AND NEW."seq" < 0
     AND (pg_catalog.to_jsonb(NEW) - ARRAY['seq', 'prevHash', 'hash']) = (pg_catalog.to_jsonb(OLD) - ARRAY['seq', 'prevHash', 'hash'])
     AND NEW."hash" = public.audit_log_compute_hash(NEW)
  THEN
    SELECT * INTO st FROM public."AuditChainState" WHERE "tenantId" = OLD."tenantId" FOR UPDATE;
    IF FOUND
       AND st."backfillCompletedAt" IS NULL
       AND st."legacyCount" IS NOT NULL
       AND st."legacyDone" < st."legacyCount"
       AND NEW."seq" = st."legacyDone" - st."legacyCount"
       AND NEW."prevHash" = st."cursorHash"
       AND (st."cursorCreatedAt" IS NULL OR (OLD."createdAt", OLD."id") > (st."cursorCreatedAt", st."cursorId"))
       AND NOT EXISTS (
         SELECT 1 FROM public."AuditLog" x
          WHERE x."tenantId" = OLD."tenantId" AND x."hash" IS NULL AND x."id" <> OLD."id"
            AND x."createdAt" >= COALESCE(st."cursorCreatedAt", '-infinity'::timestamp)
            AND x."createdAt" <= OLD."createdAt"
            AND (st."cursorCreatedAt" IS NULL OR (x."createdAt", x."id") > (st."cursorCreatedAt", st."cursorId"))
            AND (x."createdAt", x."id") < (OLD."createdAt", OLD."id")
       )
    THEN
      -- 事务级标记 + 触发器嵌套深度，两者同时成立状态表才放行游标推进（单靠 GUC 不够：谁都能 SET）
      PERFORM pg_catalog.set_config('signaldesk.audit_seal_tenant'::text, OLD."tenantId"::text, true);
      UPDATE public."AuditChainState"
         SET "legacyDone" = st."legacyDone" + 1,
             "cursorCreatedAt" = OLD."createdAt",
             "cursorId" = OLD."id",
             "cursorHash" = NEW."hash",
             "updatedAt" = CURRENT_TIMESTAMP
       WHERE "tenantId" = OLD."tenantId";
      PERFORM pg_catalog.set_config('signaldesk.audit_seal_tenant'::text, ''::text, true);
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'AuditLog is append-only: UPDATE is not allowed (id=%)', OLD."id"
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- 只允许删除「已被锚点覆盖且早于锚点 cutoff」的记录（保留期清理）。
-- 尚未回填的存量行 seq 为空，比较结果为 NULL，同样被拒。
CREATE OR REPLACE FUNCTION public.audit_log_guard_delete() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."AuditChainAnchor" a
     WHERE a."tenantId" = OLD."tenantId"
       AND a."seq" >= OLD."seq"
       AND OLD."createdAt" < a."cutoff"
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'AuditLog is append-only: DELETE requires a covering retention anchor (id=%, seq=%)', OLD."id", OLD."seq"
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE OR REPLACE FUNCTION public.audit_log_reject_truncate() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: TRUNCATE is not allowed', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- 锚点写入前校验：该租户已全部入链；锚点指向真实存在、哈希一致的记录；单调前进；
-- 被它覆盖的每一条都早于 cutoff；cutoff 至少在 30 天前（硬下限）。
-- why：删除守卫只认锚点，锚点本身若能乱写，守卫就形同虚设。
CREATE OR REPLACE FUNCTION public.audit_anchor_before_insert() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  row_hash TEXT;
BEGIN
  -- 回填未完成时写锚点等于允许先删存量、再按自己的意愿封存剩下的行
  IF EXISTS (SELECT 1 FROM public."AuditLog" WHERE "tenantId" = NEW."tenantId" AND "seq" IS NULL) THEN
    RAISE EXCEPTION 'AuditChainAnchor cannot be written while tenant % still has unchained audit records', NEW."tenantId"
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT "hash" INTO row_hash FROM public."AuditLog"
   WHERE "tenantId" = NEW."tenantId" AND "seq" = NEW."seq";
  IF row_hash IS NULL OR row_hash <> NEW."hash" THEN
    RAISE EXCEPTION 'AuditChainAnchor must point at an existing AuditLog row with the same hash (tenant=%, seq=%)', NEW."tenantId", NEW."seq"
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."AuditChainAnchor"
     WHERE "tenantId" = NEW."tenantId" AND "seq" >= NEW."seq"
  ) THEN
    RAISE EXCEPTION 'AuditChainAnchor must move forward (tenant=%, seq=%)', NEW."tenantId", NEW."seq"
      USING ERRCODE = 'check_violation';
  END IF;

  -- 列是「存 UTC 的无时区 timestamp」，与当前时间比较也换算到 UTC，不受会话时区影响
  IF NEW."cutoff" > (pg_catalog.now() AT TIME ZONE 'UTC') - interval '30 days' THEN
    RAISE EXCEPTION 'AuditChainAnchor cutoff must be at least 30 days in the past'
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."AuditLog"
     WHERE "tenantId" = NEW."tenantId" AND "seq" <= NEW."seq" AND "createdAt" >= NEW."cutoff"
  ) THEN
    RAISE EXCEPTION 'AuditChainAnchor would cover records newer than its cutoff (tenant=%, seq=%)', NEW."tenantId", NEW."seq"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.audit_anchor_reject_change() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'AuditChainAnchor is append-only'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- 状态表守卫（INSERT / UPDATE / DELETE）。
CREATE OR REPLACE FUNCTION public.audit_state_guard() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  nulls INTEGER;
  genesis CONSTANT TEXT := pg_catalog.repeat('0'::text, 64::integer);
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'AuditChainState rows cannot be deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."tenantId" <> OLD."tenantId"
       OR (OLD."legacyCount" IS NOT NULL AND NEW."legacyCount" IS DISTINCT FROM OLD."legacyCount")
       OR (OLD."legacyTailHash" IS NOT NULL AND NEW."legacyTailHash" IS DISTINCT FROM OLD."legacyTailHash")
       OR (OLD."backfillCompletedAt" IS NOT NULL AND NEW."backfillCompletedAt" IS DISTINCT FROM OLD."backfillCompletedAt")
       OR (OLD."backfillStartedAt" IS NOT NULL AND NEW."backfillStartedAt" IS DISTINCT FROM OLD."backfillStartedAt")
    THEN
      RAISE EXCEPTION 'AuditChainState: write-once fields cannot be changed' USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF (NEW."legacyDone", NEW."cursorCreatedAt", NEW."cursorId", NEW."cursorHash")
       IS DISTINCT FROM (OLD."legacyDone", OLD."cursorCreatedAt", OLD."cursorId", OLD."cursorHash") THEN
      IF OLD."legacyCount" IS NULL AND NEW."legacyCount" IS NOT NULL THEN
        -- 初始化：游标只能落在起点
        IF NEW."legacyDone" <> 0 OR NEW."cursorCreatedAt" IS NOT NULL OR NEW."cursorId" IS NOT NULL
           OR NEW."cursorHash" IS DISTINCT FROM genesis THEN
          RAISE EXCEPTION 'AuditChainState: backfill must start from the genesis position' USING ERRCODE = 'insufficient_privilege';
        END IF;
      ELSIF pg_catalog.pg_trigger_depth() < 2
         OR pg_catalog.current_setting('signaldesk.audit_seal_tenant'::text, true) IS DISTINCT FROM OLD."tenantId"
         OR OLD."backfillCompletedAt" IS NOT NULL
         OR NEW."legacyDone" <> OLD."legacyDone" + 1 THEN
        RAISE EXCEPTION 'AuditChainState: the backfill cursor only advances by sealing the next legacy record' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  ELSE
    IF NEW."legacyDone" <> 0 OR NEW."cursorCreatedAt" IS NOT NULL OR NEW."cursorId" IS NOT NULL
       OR NEW."cursorHash" IS NOT NULL OR NEW."legacyTailHash" IS NOT NULL THEN
      RAISE EXCEPTION 'AuditChainState: new rows must start empty' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- L 第一次写入必须等于实际未入链行数
  IF NEW."legacyCount" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."legacyCount" IS NULL) THEN
    SELECT pg_catalog.count(*)::int INTO nulls FROM public."AuditLog" WHERE "tenantId" = NEW."tenantId" AND "hash" IS NULL;
    IF NEW."legacyCount" <> nulls THEN
      RAISE EXCEPTION 'AuditChainState: legacyCount must equal the number of unchained records (%)', nulls USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- 完成标记：全部入链、计数对上、链尾就是游标 hash
  IF NEW."backfillCompletedAt" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."backfillCompletedAt" IS NULL) THEN
    IF EXISTS (SELECT 1 FROM public."AuditLog" WHERE "tenantId" = NEW."tenantId" AND "seq" IS NULL)
       OR COALESCE(NEW."legacyCount", 0) <> NEW."legacyDone"
       OR (COALESCE(NEW."legacyCount", 0) > 0 AND NEW."legacyTailHash" IS DISTINCT FROM NEW."cursorHash")
       OR (COALESCE(NEW."legacyCount", 0) = 0 AND NEW."legacyTailHash" IS NOT NULL) THEN
      RAISE EXCEPTION 'AuditChainState: backfill cannot be marked complete' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW."legacyTailHash" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."legacyTailHash" IS NULL) THEN
    RAISE EXCEPTION 'AuditChainState: legacyTailHash is set only on completion' USING ERRCODE = 'check_violation';
  END IF;

  -- 清理下限三列：只能经 audit_chain_set_retention_floor 修改（它设置事务级标记）。
  -- 应用账号对状态表本来就没有写权限；这一条防的是 owner 级账号的直接 UPDATE / INSERT。
  IF (TG_OP = 'INSERT' AND (NEW."retentionFloorDays" IS NOT NULL OR NEW."retentionFloorPendingDays" IS NOT NULL OR NEW."retentionFloorPendingAt" IS NOT NULL))
     OR (TG_OP = 'UPDATE' AND (NEW."retentionFloorDays", NEW."retentionFloorPendingDays", NEW."retentionFloorPendingAt")
                              IS DISTINCT FROM (OLD."retentionFloorDays", OLD."retentionFloorPendingDays", OLD."retentionFloorPendingAt")) THEN
    IF pg_catalog.current_setting('signaldesk.audit_floor_tenant'::text, true) IS DISTINCT FROM NEW."tenantId" THEN
      RAISE EXCEPTION 'AuditChainState: the retention floor can only be changed through audit_chain_set_retention_floor' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- 检查点：只能前进，且必须指向真实的链位置（某条记录、某个锚点，或链头前的创世位置）
  IF TG_OP = 'UPDATE' AND OLD."checkpointSeq" IS NOT NULL AND NEW."checkpointSeq" IS NULL THEN
    RAISE EXCEPTION 'AuditChainState: checkpoint cannot be cleared' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."checkpointSeq" IS NOT NULL
     AND (TG_OP = 'INSERT' OR (NEW."checkpointSeq", NEW."checkpointHash") IS DISTINCT FROM (OLD."checkpointSeq", OLD."checkpointHash")) THEN
    IF TG_OP = 'UPDATE' AND OLD."checkpointSeq" IS NOT NULL AND NEW."checkpointSeq" < OLD."checkpointSeq" THEN
      RAISE EXCEPTION 'AuditChainState: checkpoint can only move forward' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT (
      EXISTS (SELECT 1 FROM public."AuditLog" WHERE "tenantId" = NEW."tenantId" AND "seq" = NEW."checkpointSeq" AND "hash" = NEW."checkpointHash")
      OR EXISTS (SELECT 1 FROM public."AuditChainAnchor" WHERE "tenantId" = NEW."tenantId" AND "seq" = NEW."checkpointSeq" AND "hash" = NEW."checkpointHash")
      OR (NEW."checkpointSeq" <= 0 AND NEW."checkpointHash" = genesis
          AND NOT EXISTS (SELECT 1 FROM public."AuditLog" WHERE "tenantId" = NEW."tenantId" AND "seq" = NEW."checkpointSeq"))
    ) THEN
      RAISE EXCEPTION 'AuditChainState: checkpoint must point at a real chain position' USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. 运维函数（SECURITY DEFINER）
-- ---------------------------------------------------------------------------
-- 最小权限部署时，应用账号只需 AuditLog 的 SELECT/INSERT、两张辅助表的 SELECT，
-- 外加本节 SECURITY DEFINER 函数的 EXECUTE（GRANT 清单见 docs）。函数以迁移执行账号（表 owner）身份运行，
-- 函数体只做各自那一件事。默认从 PUBLIC 收回 EXECUTE：清理函数能删数据，不能谁连得上库谁就能调。
--
-- 防名称劫持（本迁移所有函数，含触发器函数，都这样写）：
--   * SET search_path = pg_catalog, pg_temp —— 不含 public，pg_temp 显式放最后。
--     - 不写 pg_temp 的话 PostgreSQL 会隐式把它排在最前面查表：有 TEMP 权限的账号建一张同名临时表，
--       SECURITY DEFINER 函数和触发器就会去读它（伪锚点、伪状态）。pg_temp 里的函数与运算符本来就
--       不参与解析，放最后只影响表。
--     - 不含 public：函数与运算符解析只看 search_path 里的 schema。只要 public 在路径上，任何在 public
--       有 CREATE 权限的账号都能建一个「参数类型更贴合」的同名重载（例如 hashtextextended(text, integer)，
--       比 pg_catalog 里的 (text, bigint) 少一次隐式转换），SECURITY DEFINER 函数就会以 owner 身份执行它。
--   * 函数体里的自建表、类型、函数一律写 public."X"；内置函数写 pg_catalog.xxx(...)，参数显式转换到
--     内置签名的确切类型（0::bigint、'UTF8'::name、'hex'::text …），哈希路径上的文本拼接用 pg_catalog.textcat。
--   * 运算符（=、<、||、->>、jsonb - text[]、IS DISTINCT FROM 等）未逐个写成 OPERATOR(pg_catalog.x)：
--     审查结论是 search_path 只含 pg_catalog（pg_temp 不参与运算符解析），运算符只可能解析到 pg_catalog，
--     public 里的同名运算符不可见；再写 OPERATOR() 只会让守卫逻辑难以审读。
--   三层都做：任何一处疏漏都还有另一道。

-- 清理下限：存在 AuditChainState 的 retentionFloor* 列里（应用账号对该表只有 SELECT），
-- 只能经 audit_chain_set_retention_floor（SECURITY DEFINER）修改。0 = 永久保留（拒绝任何清理）。
-- 从未设置过时按 365 天（保守）。降低下限要 30 天后才生效，期间仍按旧值。
CREATE OR REPLACE FUNCTION public.audit_chain_effective_floor(p_tenant TEXT) RETURNS INTEGER
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT COALESCE((
    SELECT CASE
             WHEN s."retentionFloorPendingAt" IS NOT NULL
              AND s."retentionFloorPendingAt" <= (pg_catalog.now() AT TIME ZONE 'UTC')
             THEN s."retentionFloorPendingDays"
             ELSE s."retentionFloorDays"
           END
      FROM public."AuditChainState" s
     WHERE s."tenantId" = p_tenant
  ), 365)
$$;

-- 设置清理下限（保存保留期时由应用调用；每日任务也会按本轮生效保留期调用，值不变则什么都不做）。
--   提高（含改为永久 0）：立即生效；降低：记为挂起，30 天后生效，期间仍按旧值。
--   每次实际变更都在哈希链上写一条 AUDIT_RETENTION 记录（谁、从多少到多少、何时生效）。
-- why 降低要等：下限是删证据前的最后一道闸，被盗的应用账号或误操作一次改小就立刻删掉近期记录
-- 是不可逆的；留 30 天窗口，链上的变更记录与每日链尾外送足以让人在生效前发现。
CREATE OR REPLACE FUNCTION public.audit_chain_set_retention_floor(p_tenant TEXT, p_days INTEGER, p_actor TEXT)
RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  st public."AuditChainState";
  cur INTEGER;
  rank_new NUMERIC;
  rank_cur NUMERIC;
  pending_at TIMESTAMP(3);
  now_utc TIMESTAMP(3) := (pg_catalog.now() AT TIME ZONE 'UTC');
BEGIN
  IF p_days IS NULL OR (p_days <> 0 AND p_days < 31) THEN
    RAISE EXCEPTION 'audit_chain_set_retention_floor: days must be 0 (forever) or >= 31, got %', p_days
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.textcat('audit_floor:'::text, p_tenant::text), 0::bigint));
  PERFORM pg_catalog.set_config('signaldesk.audit_floor_tenant'::text, p_tenant::text, true);

  SELECT * INTO st FROM public."AuditChainState" WHERE "tenantId" = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    -- 迁移后新建的租户：补一行（无存量、回填已完成）
    INSERT INTO public."AuditChainState" ("tenantId", "legacyCount", "backfillCompletedAt", "updatedAt")
    VALUES (p_tenant, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
    SELECT * INTO st FROM public."AuditChainState" WHERE "tenantId" = p_tenant FOR UPDATE;
  END IF;

  -- 到期的挂起值先转正
  IF st."retentionFloorPendingAt" IS NOT NULL AND st."retentionFloorPendingAt" <= now_utc THEN
    UPDATE public."AuditChainState"
       SET "retentionFloorDays" = st."retentionFloorPendingDays", "retentionFloorPendingDays" = NULL,
           "retentionFloorPendingAt" = NULL, "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = p_tenant;
    st."retentionFloorDays" := st."retentionFloorPendingDays";
    st."retentionFloorPendingDays" := NULL;
    st."retentionFloorPendingAt" := NULL;
  END IF;

  cur := COALESCE(st."retentionFloorDays", 365);
  rank_new := CASE WHEN p_days = 0 THEN 'Infinity'::numeric ELSE p_days::numeric END;
  rank_cur := CASE WHEN cur = 0 THEN 'Infinity'::numeric ELSE cur::numeric END;

  IF st."retentionFloorDays" IS NOT DISTINCT FROM p_days AND st."retentionFloorPendingAt" IS NULL THEN
    PERFORM pg_catalog.set_config('signaldesk.audit_floor_tenant'::text, ''::text, true);
    RETURN cur;                                   -- 无变化
  END IF;
  IF rank_new < rank_cur AND st."retentionFloorPendingDays" IS NOT DISTINCT FROM p_days THEN
    PERFORM pg_catalog.set_config('signaldesk.audit_floor_tenant'::text, ''::text, true);
    RETURN cur;                                   -- 同一个降低请求已在挂起
  END IF;

  IF rank_new >= rank_cur THEN
    UPDATE public."AuditChainState"
       SET "retentionFloorDays" = p_days, "retentionFloorPendingDays" = NULL, "retentionFloorPendingAt" = NULL,
           "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = p_tenant;
    pending_at := NULL;
  ELSE
    pending_at := now_utc + pg_catalog.make_interval(days => 30);
    UPDATE public."AuditChainState"
       SET "retentionFloorDays" = cur, "retentionFloorPendingDays" = p_days, "retentionFloorPendingAt" = pending_at,
           "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = p_tenant;
  END IF;
  PERFORM pg_catalog.set_config('signaldesk.audit_floor_tenant'::text, ''::text, true);

  INSERT INTO public."AuditLog" ("id", "tenantId", "userName", "type", "action", "severity", "metadata")
  VALUES (
    pg_catalog.gen_random_uuid()::text, p_tenant, p_actor, 'AUDIT_RETENTION',
    CASE WHEN pending_at IS NULL THEN '审计清理下限已调整（立即生效）' ELSE '审计清理下限将降低（30 天后生效）' END,
    (CASE WHEN pending_at IS NULL THEN 'INFO' ELSE 'WARNING' END)::public."AuditSeverity",
    pg_catalog.jsonb_build_object('event', 'retention_floor_change', 'fromDays', cur, 'toDays', p_days,
                                  'effectiveAt', COALESCE(pending_at, now_utc))
  );
  RETURN public.audit_chain_effective_floor(p_tenant);
END;
$$;
-- 存量回填的一步：给本租户按 createdAt + id 顺序的下一批（至多 p_limit 条）存量行入链。
-- 返回本批封存的行数（少于 p_limit 即表示本次调用完成了该租户，或已无可封存的行）；
-- -1 别的会话正在回填该租户；-2 早已完成或无状态行；-3 已无未入链行但计数对不上（被人删过行），需人工排查。
--
-- 一次调用 = 一个短事务：游标由封存触发器逐条推进、随本批一起提交，进程被杀也能从提交点续跑。
CREATE OR REPLACE FUNCTION public.audit_chain_backfill_step(p_tenant TEXT, p_limit INTEGER) RETURNS INTEGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  st public."AuditChainState";
  r public."AuditLog";
  n INTEGER := 0;
  done INTEGER;
  prev TEXT;
  total INTEGER;
BEGIN
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.textcat('audit_backfill:'::text, p_tenant::text), 0::bigint)) THEN
    RETURN -1;
  END IF;

  SELECT * INTO st FROM public."AuditChainState" WHERE "tenantId" = p_tenant FOR UPDATE;
  IF NOT FOUND OR st."backfillCompletedAt" IS NOT NULL THEN
    RETURN -2;
  END IF;

  -- 首次：数出存量行数，定下负数 seq 段的起点。迁移之后插入的行都由触发器带上了 hash，
  -- 所以 hash 为空的集合从此固定不变（存量行也删不掉：删除守卫拒绝 seq 为空的行）。
  IF st."legacyCount" IS NULL THEN
    SELECT pg_catalog.count(*)::int INTO total FROM public."AuditLog" WHERE "tenantId" = p_tenant AND "hash" IS NULL;
    UPDATE public."AuditChainState"
       SET "legacyCount" = total, "legacyDone" = 0, "cursorHash" = pg_catalog.repeat('0'::text, 64::integer),
           "backfillStartedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = p_tenant;
    SELECT * INTO st FROM public."AuditChainState" WHERE "tenantId" = p_tenant;
  END IF;

  done := st."legacyDone";
  prev := st."cursorHash";

  FOR r IN
    SELECT * FROM public."AuditLog"
     WHERE "tenantId" = p_tenant AND "hash" IS NULL
       AND "createdAt" >= COALESCE(st."cursorCreatedAt", '-infinity'::timestamp)
       AND (st."cursorCreatedAt" IS NULL OR ("createdAt", "id") > (st."cursorCreatedAt", st."cursorId"))
     ORDER BY "createdAt", "id"
     LIMIT p_limit
  LOOP
    done := done + 1;
    -- 第 1 条 = -L，第 L 条 = -1
    r."seq" := done - st."legacyCount" - 1;
    r."prevHash" := prev;
    r."hash" := public.audit_log_compute_hash(r);
    UPDATE public."AuditLog" SET "seq" = r."seq", "prevHash" = r."prevHash", "hash" = r."hash" WHERE "id" = r."id";
    prev := r."hash";
    n := n + 1;
  END LOOP;

  IF n < p_limit THEN
    IF done <> st."legacyCount" THEN
      RETURN -3;
    END IF;
    UPDATE public."AuditChainState"
       SET "backfillCompletedAt" = CURRENT_TIMESTAMP,
           "legacyTailHash" = CASE WHEN st."legacyCount" > 0 THEN prev ELSE NULL END,
           "updatedAt" = CURRENT_TIMESTAMP
     WHERE "tenantId" = p_tenant;
    -- 把存量段的 L 与链尾 hash 写进新段：此后校验以这条链内记录为准，状态列被改也骗不过去
    IF st."legacyCount" > 0 THEN
      INSERT INTO public."AuditLog" ("id", "tenantId", "type", "action", "severity", "metadata")
      VALUES (
        pg_catalog.gen_random_uuid()::text, p_tenant, 'AUDIT_VERIFY',
        '存量审计记录入链完成（' || st."legacyCount" || ' 条）', 'INFO',
        pg_catalog.jsonb_build_object('event', 'legacy_backfill_complete', 'legacyCount', st."legacyCount", 'legacyTailHash', prev)
      );
    END IF;
  END IF;
  RETURN n;
END;
$$;

-- 保留期清理的一步：先写锚点（触发器校验其合法性），再删被覆盖的链头；每次至多 p_max_rows 行，
-- 调用方循环直到 deleted = 0。skipped：LOCKED 别的会话在清理；BACKFILLING 存量尚未入链。
-- 边界取「第一条不早于 cutoff 的记录的前一条」：createdAt 与 seq 不保证同序，按「早于 cutoff 的
-- 最大 seq」删会在链中间挖洞。seq 0 不存在：第一条保留的是 1 时，边界退到 -1。
CREATE OR REPLACE FUNCTION public.audit_chain_purge(p_tenant TEXT, p_cutoff TIMESTAMP(3), p_max_rows INTEGER)
RETURNS TABLE (deleted INTEGER, anchor_seq INTEGER, skipped TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  st public."AuditChainState";
  floor_seq INTEGER;
  first_kept INTEGER;
  max_seq INTEGER;
  boundary INTEGER;
  cap INTEGER;
  cnt INTEGER;
  floor_days INTEGER;
BEGIN
  -- 保留期下限：调用方传来的 cutoff 比租户的生效下限更近，直接拒绝。
  -- why：这个函数能删数据，不能只信调用方算的 cutoff（应用 bug、被盗的应用账号）。
  -- 下限存在 owner-only 的状态列里，降低要等 30 天（见 audit_chain_set_retention_floor）。
  floor_days := public.audit_chain_effective_floor(p_tenant);
  IF floor_days = 0 THEN
    RAISE EXCEPTION 'audit_chain_purge: tenant % keeps audit records forever', p_tenant
      USING ERRCODE = 'check_violation';
  END IF;
  floor_days := GREATEST(floor_days, 31);
  IF p_cutoff > (pg_catalog.now() AT TIME ZONE 'UTC') - pg_catalog.make_interval(days => floor_days) THEN
    RAISE EXCEPTION 'audit_chain_purge: cutoff % violates the tenant retention floor of % days', p_cutoff, floor_days
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.textcat('audit_purge:'::text, p_tenant::text), 0::bigint)) THEN
    RETURN QUERY SELECT 0, NULL::int, 'LOCKED'::text; RETURN;
  END IF;
  SELECT * INTO st FROM public."AuditChainState" WHERE "tenantId" = p_tenant;
  IF FOUND AND st."backfillCompletedAt" IS NULL THEN
    RETURN QUERY SELECT 0, NULL::int, 'BACKFILLING'::text; RETURN;
  END IF;

  SELECT pg_catalog.max(a."seq") INTO floor_seq FROM public."AuditChainAnchor" a WHERE a."tenantId" = p_tenant;
  IF floor_seq IS NULL THEN
    floor_seq := CASE WHEN COALESCE(st."legacyCount", 0) > 0 THEN -st."legacyCount" - 1 ELSE 0 END;
  END IF;
  SELECT pg_catalog.min(l."seq") INTO first_kept FROM public."AuditLog" l WHERE l."tenantId" = p_tenant AND l."createdAt" >= p_cutoff;
  SELECT pg_catalog.max(l."seq") INTO max_seq FROM public."AuditLog" l WHERE l."tenantId" = p_tenant;
  IF max_seq IS NULL THEN
    RETURN QUERY SELECT 0, NULL::int, NULL::text; RETURN;
  END IF;
  boundary := COALESCE(first_kept - 1, max_seq);
  IF boundary = 0 THEN boundary := -1; END IF;

  -- 分批：本次至多删 p_max_rows 行，避免首次清理一次删掉多年积压、事务过长
  SELECT l."seq" INTO cap FROM public."AuditLog" l
   WHERE l."tenantId" = p_tenant AND l."seq" > floor_seq
   ORDER BY l."seq" OFFSET GREATEST(p_max_rows, 1) - 1 LIMIT 1;
  IF cap IS NOT NULL AND cap < boundary THEN boundary := cap; END IF;

  IF boundary <= floor_seq THEN
    RETURN QUERY SELECT 0, NULL::int, NULL::text; RETURN;
  END IF;

  SELECT pg_catalog.count(*)::int INTO cnt FROM public."AuditLog" l WHERE l."tenantId" = p_tenant AND l."seq" <= boundary;
  -- 删之前先在链上留一条 CRITICAL 记录：下限、cutoff、边界、预计删除行数。
  -- 这条记录在链尾，不在被删区间里；之后即使删除出了问题，链上也有据可查。
  INSERT INTO public."AuditLog" ("id", "tenantId", "type", "action", "severity", "metadata")
  VALUES (
    pg_catalog.gen_random_uuid()::text, p_tenant, 'AUDIT_RETENTION',
    '保留期清理：即将删除 ' || cnt || ' 条审计记录', 'CRITICAL'::public."AuditSeverity",
    pg_catalog.jsonb_build_object('event', 'retention_purge', 'floorDays', floor_days, 'cutoff', p_cutoff,
                                  'boundarySeq', boundary, 'expectedDeleted', cnt)
  );  INSERT INTO public."AuditChainAnchor" ("tenantId", "seq", "hash", "cutoff", "deletedCount")
  SELECT l."tenantId", l."seq", l."hash", p_cutoff, cnt FROM public."AuditLog" l
   WHERE l."tenantId" = p_tenant AND l."seq" = boundary;
  DELETE FROM public."AuditLog" l WHERE l."tenantId" = p_tenant AND l."seq" <= boundary;
  GET DIAGNOSTICS cnt = ROW_COUNT;
  RETURN QUERY SELECT cnt, boundary, NULL::text;
END;
$$;

-- 记录每日校验检查点（状态表守卫会校验它指向真实的链位置、只能前进）
CREATE OR REPLACE FUNCTION public.audit_chain_save_checkpoint(p_tenant TEXT, p_seq INTEGER, p_hash TEXT, p_full BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- 迁移后新建的租户没有状态行：补一行，标记为无存量、回填已完成
  INSERT INTO public."AuditChainState" ("tenantId", "legacyCount", "backfillCompletedAt", "checkpointSeq", "checkpointHash", "checkpointAt", "lastFullVerifyAt", "updatedAt")
  VALUES (p_tenant, 0, CURRENT_TIMESTAMP, p_seq, p_hash, CURRENT_TIMESTAMP, CASE WHEN p_full THEN CURRENT_TIMESTAMP END, CURRENT_TIMESTAMP)
  ON CONFLICT ("tenantId") DO UPDATE SET
    "checkpointSeq" = EXCLUDED."checkpointSeq",
    "checkpointHash" = EXCLUDED."checkpointHash",
    "checkpointAt" = EXCLUDED."checkpointAt",
    "lastFullVerifyAt" = COALESCE(EXCLUDED."lastFullVerifyAt", public."AuditChainState"."lastFullVerifyAt"),
    "updatedAt" = CURRENT_TIMESTAMP;
END;
$$;

-- 回填全部完成后 VALIDATE 两个 NOT VALID 约束（只拿 SHARE UPDATE EXCLUSIVE，不阻塞读写）。
-- 仍有租户未完成时什么都不做，返回 false。
CREATE OR REPLACE FUNCTION public.audit_chain_validate_constraints() RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."AuditChainState" WHERE "backfillCompletedAt" IS NULL) THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AuditLog"'::regclass AND conname = 'AuditLog_chain_sealed_check' AND NOT convalidated) THEN
    ALTER TABLE public."AuditLog" VALIDATE CONSTRAINT "AuditLog_chain_sealed_check";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."AuditLog"'::regclass AND conname = 'AuditLog_userId_fkey' AND NOT convalidated) THEN
    ALTER TABLE public."AuditLog" VALIDATE CONSTRAINT "AuditLog_userId_fkey";
  END IF;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.audit_chain_backfill_step(TEXT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.audit_chain_purge(TEXT, TIMESTAMP(3), INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.audit_chain_save_checkpoint(TEXT, INTEGER, TEXT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.audit_chain_validate_constraints() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.audit_chain_set_retention_floor(TEXT, INTEGER, TEXT) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 5. 约束（不扫存量的写法；唯一索引见 20261023000008）
-- ---------------------------------------------------------------------------
-- NOT VALID：只约束此后写入/更新的行。回填全部完成后由 public.audit_chain_validate_constraints() 验证。
-- 之后即使有人关掉触发器（session_replication_role = replica）也插不进未入链的记录。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
                  WHERE conrelid = 'public."AuditLog"'::regclass AND conname = 'AuditLog_chain_sealed_check') THEN
    ALTER TABLE public."AuditLog" ADD CONSTRAINT "AuditLog_chain_sealed_check"
      CHECK ("seq" IS NOT NULL AND "prevHash" IS NOT NULL AND "hash" IS NOT NULL) NOT VALID;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. 触发器
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditLog"'::regclass AND tgname = 'audit_log_chain_insert') THEN
    CREATE TRIGGER audit_log_chain_insert
      BEFORE INSERT ON public."AuditLog"
      FOR EACH ROW EXECUTE FUNCTION public.audit_log_chain_before_insert();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditLog"'::regclass AND tgname = 'audit_log_no_update') THEN
    CREATE TRIGGER audit_log_no_update
      BEFORE UPDATE ON public."AuditLog"
      FOR EACH ROW EXECUTE FUNCTION public.audit_log_guard_update();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditLog"'::regclass AND tgname = 'audit_log_guard_delete') THEN
    CREATE TRIGGER audit_log_guard_delete
      BEFORE DELETE ON public."AuditLog"
      FOR EACH ROW EXECUTE FUNCTION public.audit_log_guard_delete();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditLog"'::regclass AND tgname = 'audit_log_no_truncate') THEN
    CREATE TRIGGER audit_log_no_truncate
      BEFORE TRUNCATE ON public."AuditLog"
      FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_reject_truncate();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditChainAnchor"'::regclass AND tgname = 'audit_anchor_validate_insert') THEN
    CREATE TRIGGER audit_anchor_validate_insert
      BEFORE INSERT ON public."AuditChainAnchor"
      FOR EACH ROW EXECUTE FUNCTION public.audit_anchor_before_insert();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditChainAnchor"'::regclass AND tgname = 'audit_anchor_no_update') THEN
    CREATE TRIGGER audit_anchor_no_update
      BEFORE UPDATE OR DELETE ON public."AuditChainAnchor"
      FOR EACH ROW EXECUTE FUNCTION public.audit_anchor_reject_change();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditChainAnchor"'::regclass AND tgname = 'audit_anchor_no_truncate') THEN
    CREATE TRIGGER audit_anchor_no_truncate
      BEFORE TRUNCATE ON public."AuditChainAnchor"
      FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_reject_truncate();
  END IF;
END;
$$;

-- 状态表的初始行已在上面插入，守卫触发器最后建
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditChainState"'::regclass AND tgname = 'audit_state_guard') THEN
    CREATE TRIGGER audit_state_guard
      BEFORE INSERT OR UPDATE OR DELETE ON public."AuditChainState"
      FOR EACH ROW EXECUTE FUNCTION public.audit_state_guard();
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid = 'public."AuditChainState"'::regclass AND tgname = 'audit_state_no_truncate') THEN
    CREATE TRIGGER audit_state_no_truncate
      BEFORE TRUNCATE ON public."AuditChainState"
      FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_reject_truncate();
  END IF;
END;
$$;
