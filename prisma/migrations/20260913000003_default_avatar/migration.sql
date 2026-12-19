-- 默认头像改为内置 RST 圆环标：新用户列默认值，存量空头像一并补上
ALTER TABLE "User" ALTER COLUMN "avatar" SET DEFAULT '/brand/rst-mark.svg';
UPDATE "User" SET "avatar" = '/brand/rst-mark.svg' WHERE "avatar" IS NULL;
