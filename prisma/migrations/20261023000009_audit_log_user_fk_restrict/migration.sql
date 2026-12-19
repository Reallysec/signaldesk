-- 锁等待上限：拿不到锁 2 秒即报错（SQLSTATE 55P03），不在 pg_dump / 长事务后面无限排队，
-- 也不让排在它后面的业务读写一起卡住。整份文件是一个隐式事务，SET LOCAL 只管本文件，失败即整体回滚；
-- docker/entrypoint.mjs 认出 55P03 后标记 rolled-back 并退避重试。
SET LOCAL lock_timeout = '2s';

-- 用户被硬删时不再把审计里的 userId 置空：那是一次 UPDATE，会改动已入链的字段（审计哈希链，20261022000004）。
-- 换外键要对 "AuditLog" 与 "User" 拿 ACCESS EXCLUSIVE，单独一个文件，事务里只有这两步，锁拿到即放。
-- NOT VALID：存量行本来就满足该外键，不扫表；回填完成后由 audit_chain_validate_constraints() 与 CHECK 一起 VALIDATE。
-- 已经是 RESTRICT 的库（应用过旧版 20261022000004 的库）跳过，不再碰锁。
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public."AuditLog"'::regclass AND conname = 'AuditLog_userId_fkey' AND confdeltype = 'r'
  ) THEN
    ALTER TABLE public."AuditLog" DROP CONSTRAINT IF EXISTS "AuditLog_userId_fkey";
    ALTER TABLE public."AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES public."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
  END IF;
END;
$$;
