-- 新建用户的 workSchedule 默认值去掉 timezone 字段。
-- why：@default 只能写死一个值，写死 Asia/Shanghai 会让海外部署新建的账号
-- 排班整体错 8 小时，且 isOnDuty() 的 DEFAULT_TIMEZONE 回落永远走不到。
-- 已有行不动：显式配过时区的账号（含中文部署的存量数据）行为不变。
ALTER TABLE "User"
  ALTER COLUMN "workSchedule"
  SET DEFAULT '{"workDays":[1,2,3,4,5],"startTime":"09:00","endTime":"18:00"}';
