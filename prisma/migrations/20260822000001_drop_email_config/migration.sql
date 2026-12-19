-- 删除 EmailConfig 废表。
--
-- why：邮件通道的实际配置存在 NotificationChannel（type='EMAIL'），
-- EmailConfig 零 Prisma 调用 —— 建表以来只有种子脚本写过一条演示数据。
-- 两套结构并存会让后续开发往错的那张表上接线；顺带清掉一处明文口令存储。
DROP TABLE IF EXISTS "EmailConfig";
