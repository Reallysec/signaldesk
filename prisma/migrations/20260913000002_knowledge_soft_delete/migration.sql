-- 知识库删除改软删：任何登录用户都曾能硬删他人文章，改成 isDeleted 标记以便恢复
ALTER TABLE "KnowledgeArticle" ADD COLUMN "isDeleted" BOOLEAN NOT NULL DEFAULT false,
                               ADD COLUMN "deletedAt" TIMESTAMP(3);

CREATE INDEX "KnowledgeArticle_tenantId_isDeleted_idx" ON "KnowledgeArticle"("tenantId", "isDeleted");
