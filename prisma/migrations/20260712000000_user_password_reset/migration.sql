-- schema.prisma 已声明但历史迁移缺失的 User 密码重置字段。
-- 注意：prisma migrate diff 会额外报 DROP INDEX *_trgm_idx，那是 fulltext 迁移用裸 SQL
-- 建的 GIN trgm 索引（schema 无法表达），属预期差异，勿纳入本迁移，否则会误删全文检索索引。
-- AlterTable
ALTER TABLE "User" ADD COLUMN     "passwordResetExpiresAt" TIMESTAMP(3),
ADD COLUMN     "passwordResetToken" TEXT;
