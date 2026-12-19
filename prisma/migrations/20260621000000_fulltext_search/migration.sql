-- 工单全文/子串搜索加速
--
-- 现状：工单列表搜索用 ILIKE '%关键词%' 扫 title/description/ticketNumber，
-- 无索引时是全表顺序扫描，数据量一大就慢。
--
-- 方案：启用 pg_trgm 扩展并建 GIN 三元组索引。它能让 ILIKE '%x%' 这类
-- 子串匹配走索引（而非 seq scan），且对中文同样有效（按三元组切分），
-- 因此无需改动现有查询语义，搜索直接变快。

-- 1. 启用 pg_trgm 扩展（提供 gin_trgm_ops 操作符类）
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. 对常用搜索字段建 GIN 三元组索引
CREATE INDEX IF NOT EXISTS "Ticket_title_trgm_idx"
  ON "Ticket" USING gin ("title" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Ticket_description_trgm_idx"
  ON "Ticket" USING gin ("description" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Ticket_ticketNumber_trgm_idx"
  ON "Ticket" USING gin ("ticketNumber" gin_trgm_ops);

-- 3. 知识库 / 处置剧本标题也常被搜索，一并加速
CREATE INDEX IF NOT EXISTS "KnowledgeArticle_title_trgm_idx"
  ON "KnowledgeArticle" USING gin ("title" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "Playbook_title_trgm_idx"
  ON "Playbook" USING gin ("title" gin_trgm_ops);
