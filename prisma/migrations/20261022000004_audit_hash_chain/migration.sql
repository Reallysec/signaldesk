-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 审计日志防篡改（哈希链）第 1 步：只加列。分三步，顺序不能换：
--   1. 本文件：加三个可空列（ADD COLUMN IF NOT EXISTS，升级前预建过的库直接跳过），只是元数据变更；
--   2. 20261023000008：CONCURRENTLY 建 (tenantId, seq) 唯一索引，不阻塞读写；
--   3. 20261023000010：建表、函数、约束与触发器。
-- why 触发器必须在索引之后：插入触发器按 (tenantId, seq) 找链尾，没有索引时每条审计插入都要全表扫一遍
-- （100 万行约 300 ms），同租户的插入又被 advisory lock 串成一队。
-- 链结构与防篡改边界见 20261023000010 顶部说明。

-- ---------------------------------------------------------------------------
-- 0. 前置检查
-- ---------------------------------------------------------------------------
-- 只支持 public schema：函数体内的表名全部写死为 public."X"（防 search_path / pg_temp 劫持，见 §4）。
-- DATABASE_URL 带 ?schema=其他 时在这里明确失败，而不是建出一套指向错误表的触发器。
DO $$
BEGIN
  IF pg_catalog.current_schema() IS DISTINCT FROM 'public' THEN
    RAISE EXCEPTION 'The audit hash chain migration supports the public schema only (current schema: %). Remove ?schema= from DATABASE_URL or use public.', pg_catalog.current_schema();
  END IF;
END;
$$;

-- public 对 PUBLIC 开放 CREATE（PostgreSQL 14 及以前的默认）时只告警、不改权限：
-- 收回 CREATE 可能打断客户既有的建表流程，生产不能因迁移出问题。函数自身已不受影响（search_path 不含
-- public、内置函数全限定），这里提醒的是纵深防御；应用每日任务也会告警并通知管理员一次。
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_namespace n,
           pg_catalog.aclexplode(COALESCE(n.nspacl, pg_catalog.acldefault('n'::"char", n.nspowner))) a
     WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE'
  ) THEN
    RAISE WARNING 'Schema public grants CREATE to PUBLIC. Recommended: REVOKE CREATE ON SCHEMA public FROM PUBLIC;';
  END IF;
END;
$$;

-- 手工 CONCURRENTLY 建索引中途失败会留下一个 INVALID 的同名索引，IF NOT EXISTS 会把它当成已存在，
-- 结果唯一性与链尾查找都失效。直接报错让操作者先删掉。
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'AuditLog_tenantId_seq_key' AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'Index "AuditLog_tenantId_seq_key" exists but is INVALID (an interrupted CREATE INDEX CONCURRENTLY). Run DROP INDEX "AuditLog_tenantId_seq_key"; then re-run the migration.';
  END IF;
END;
$$;

-- 1. 列
-- ---------------------------------------------------------------------------
ALTER TABLE public."AuditLog" ADD COLUMN IF NOT EXISTS "seq" INTEGER,
ADD COLUMN IF NOT EXISTS "prevHash" TEXT,
ADD COLUMN IF NOT EXISTS "hash" TEXT;
