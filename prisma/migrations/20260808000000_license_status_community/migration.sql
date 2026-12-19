-- 社区版:无证态不再记作 INVALID,单列一个 COMMUNITY 状态。
-- 注意:Postgres 不允许在「添加枚举值」的同一事务里使用该值,
-- 所以历史数据回填拆在下一个迁移 20260808000001_license_status_community_backfill。
ALTER TYPE "LicenseStatus" ADD VALUE IF NOT EXISTS 'COMMUNITY';
