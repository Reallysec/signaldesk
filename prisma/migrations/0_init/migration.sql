-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "TenantType" AS ENUM ('INTERNAL', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'TRIAL', 'EXPIRED');

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('L1_ANALYST', 'L2_ANALYST', 'L3_EXPERT', 'SOC_MANAGER', 'OPS_ADMIN', 'CUSTOMER_USER');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ON_LEAVE', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "GroupType" AS ENUM ('ASSIGNMENT', 'FUNCTIONAL', 'CUSTOM');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('NEW', 'TRIAGE', 'IN_PROGRESS', 'PENDING', 'RESOLVED', 'CLOSED', 'REOPENED');

-- CreateEnum
CREATE TYPE "TicketPriority" AS ENUM ('P1', 'P2', 'P3', 'P4');

-- CreateEnum
CREATE TYPE "TicketSource" AS ENUM ('SIEM', 'API', 'MANUAL', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "TicketRelationType" AS ENUM ('BLOCKS', 'BLOCKED_BY', 'RELATES_TO', 'DUPLICATES', 'DUPLICATED_BY', 'PARENT_OF', 'CHILD_OF');

-- CreateEnum
CREATE TYPE "AlertStatus" AS ENUM ('NEW', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED', 'FALSE_POSITIVE');

-- CreateEnum
CREATE TYPE "AlertSeverity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO');

-- CreateEnum
CREATE TYPE "AlertSourcePlatform" AS ENUM ('SPLUNK', 'ELK', 'CURATOR', 'WAZUH', 'OTHER');

-- CreateEnum
CREATE TYPE "AssignmentStrategy" AS ENUM ('LEAST_LOADED', 'SKILL_MATCH', 'ROUND_ROBIN', 'CUSTOMER_OWNER', 'MANUAL');

-- CreateEnum
CREATE TYPE "AutomationRuleStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'DRAFT');

-- CreateEnum
CREATE TYPE "AutomationTrigger" AS ENUM ('TICKET_CREATED', 'TICKET_UPDATED', 'TICKET_STATUS_CHANGED', 'ALERT_RECEIVED', 'SLA_WARNING', 'SLA_BREACHED', 'SCHEDULED');

-- CreateEnum
CREATE TYPE "RuleExecutionStatus" AS ENUM ('SUCCESS', 'FAILURE', 'PARTIAL', 'SKIPPED');

-- CreateEnum
CREATE TYPE "ChannelType" AS ENUM ('TEAMS', 'FEISHU', 'DINGTALK', 'WECOM', 'SLACK', 'EMAIL', 'SMS', 'WEBHOOK');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('TICKET_ASSIGNED', 'TICKET_UPDATED', 'TICKET_COMMENTED', 'TICKET_ESCALATED', 'TICKET_RESOLVED', 'SLA_WARNING', 'SLA_BREACHED', 'SYSTEM_ALERT', 'SIEM_SYNC_FAILED', 'MENTION', 'REMINDER');

-- CreateEnum
CREATE TYPE "NotificationPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH', 'URGENT');

-- CreateEnum
CREATE TYPE "AIProvider" AS ENUM ('OPENAI', 'ANTHROPIC', 'AZURE_OPENAI', 'DOUBAO', 'QWEN', 'ZHIPU', 'DEEPSEEK', 'BAICHUAN', 'MINIMAX', 'MOONSHOT', 'SPARK', 'HUNYUAN', 'CUSTOM');

-- CreateEnum
CREATE TYPE "SiemPlatform" AS ENUM ('SPLUNK', 'ELK', 'QRADAR', 'ARCSIGHT', 'SENTINEL', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ConfigStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'ERROR', 'TESTING');

-- CreateEnum
CREATE TYPE "AssetType" AS ENUM ('SERVER', 'WORKSTATION', 'NETWORK_DEVICE', 'FIREWALL', 'DATABASE', 'APPLICATION', 'CLOUD_RESOURCE', 'CONTAINER', 'IOT_DEVICE', 'OTHER');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'MAINTENANCE', 'DECOMMISSIONED');

-- CreateEnum
CREATE TYPE "AssetCriticality" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');

-- CreateEnum
CREATE TYPE "ArticleStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AuditSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "FavoriteType" AS ENUM ('TICKET', 'ALERT', 'ASSET', 'KNOWLEDGE', 'PLAYBOOK');

-- CreateEnum
CREATE TYPE "ReportType" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('PENDING', 'GENERATING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReportFormat" AS ENUM ('PDF', 'CSV', 'JSON');

-- CreateEnum
CREATE TYPE "SSOProviderType" AS ENUM ('SAML', 'OAUTH2', 'OIDC', 'LDAP');

-- CreateEnum
CREATE TYPE "ApiKeyStatus" AS ENUM ('ACTIVE', 'REVOKED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "LicenseType" AS ENUM ('TRIAL', 'STANDARD', 'ENTERPRISE', 'PERMANENT');

-- CreateEnum
CREATE TYPE "LicenseStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'REVOKED', 'SUSPENDED');

-- CreateTable
CREATE TABLE "Tenant" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "displayName" TEXT,
    "description" TEXT,
    "logo" TEXT,
    "type" "TenantType" NOT NULL DEFAULT 'INTERNAL',
    "status" "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "contactName" TEXT,
    "enableAiSummary" BOOLEAN NOT NULL DEFAULT true,
    "enableMcpQueries" BOOLEAN NOT NULL DEFAULT true,
    "enableAutoAssignment" BOOLEAN NOT NULL DEFAULT true,
    "enableSlaTracking" BOOLEAN NOT NULL DEFAULT true,
    "enableSiemSync" BOOLEAN NOT NULL DEFAULT true,
    "enforce2FA" BOOLEAN NOT NULL DEFAULT false,
    "maxUsers" INTEGER NOT NULL DEFAULT 100,
    "maxTicketsPerMonth" INTEGER NOT NULL DEFAULT 10000,
    "maxMcpQueriesPerDay" INTEGER NOT NULL DEFAULT 1000,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatar" TEXT,
    "phone" TEXT,
    "role" "UserRole" NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "teamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assignmentGroups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "primaryGroup" TEXT,
    "skills" JSONB NOT NULL DEFAULT '[]',
    "specializations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "currentWip" INTEGER NOT NULL DEFAULT 0,
    "maxWip" INTEGER NOT NULL DEFAULT 10,
    "lastAssignedAt" TIMESTAMP(3),
    "workSchedule" JSONB NOT NULL DEFAULT '{"workDays":[1,2,3,4,5],"startTime":"09:00","endTime":"18:00","timezone":"Asia/Shanghai"}',
    "availableForAssignment" BOOLEAN NOT NULL DEFAULT true,
    "emailNotifications" BOOLEAN NOT NULL DEFAULT true,
    "pushNotifications" BOOLEAN NOT NULL DEFAULT true,
    "totalTicketsHandled" INTEGER NOT NULL DEFAULT 0,
    "avgResolutionTimeMinutes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "slaComplianceRate" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "lastLoginAt" TIMESTAMP(3),
    "lastLoginIp" TEXT,
    "totpSecret" TEXT,
    "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "backupCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "twoFactorVerified" BOOLEAN NOT NULL DEFAULT false,
    "lastTwoFactorAt" TIMESTAMP(3),
    "preferences" JSONB NOT NULL DEFAULT '{}',
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" JSONB NOT NULL DEFAULT '[]',
    "isSystemRole" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "userCount" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Team" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "leaderId" TEXT,
    "memberIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "escalationLevel" INTEGER NOT NULL,
    "specialties" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Team_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserGroup" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "type" "GroupType" NOT NULL DEFAULT 'CUSTOM',
    "memberIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "managerId" TEXT,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "responsibleCustomers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "currentWip" INTEGER NOT NULL DEFAULT 0,
    "maxWip" INTEGER NOT NULL DEFAULT 0,
    "availableForAssignment" BOOLEAN NOT NULL DEFAULT true,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ticket" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "source" "TicketSource" NOT NULL,
    "priority" "TicketPriority" NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'NEW',
    "assignmentGroup" TEXT,
    "assigneeId" TEXT,
    "assignmentExplanation" JSONB,
    "relatedAlertIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "alertFingerprint" TEXT,
    "slaStatus" JSONB,
    "slaRuleId" TEXT,
    "aiSummary" TEXT,
    "aiSummaryGeneratedAt" TIMESTAMP(3),
    "currentLevel" TEXT,
    "customerId" TEXT,
    "customerName" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "category" TEXT,
    "subcategory" TEXT,
    "siemAlertsClosed" BOOLEAN NOT NULL DEFAULT false,
    "siemClosedAt" TIMESTAMP(3),
    "siemCloseError" TEXT,
    "siemCloseRetryCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "closedById" TEXT,
    "rawPayload" JSONB,
    "templateId" TEXT,
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Ticket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketTimeline" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "performedById" TEXT,
    "performedByName" TEXT,
    "metadata" JSONB,
    "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketTimeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketEscalation" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "fromLevel" TEXT NOT NULL,
    "toLevel" TEXT NOT NULL,
    "fromAssigneeId" TEXT,
    "toAssigneeId" TEXT,
    "reason" TEXT NOT NULL,
    "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
    "slaNode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketEscalation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketRelation" (
    "id" TEXT NOT NULL,
    "sourceTicketId" TEXT NOT NULL,
    "targetTicketId" TEXT NOT NULL,
    "relationType" "TicketRelationType" NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TicketRelation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketComment" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT,
    "isInternal" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Attachment" (
    "id" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "uploadedById" TEXT,
    "uploadedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Attachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "defaultValues" JSONB NOT NULL DEFAULT '{}',
    "customFields" JSONB NOT NULL DEFAULT '[]',
    "createdById" TEXT,
    "createdByName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isShared" BOOLEAN NOT NULL DEFAULT false,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "externalAlertId" TEXT NOT NULL,
    "sourcePlatform" "AlertSourcePlatform" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "severity" "AlertSeverity" NOT NULL,
    "status" "AlertStatus" NOT NULL DEFAULT 'NEW',
    "fingerprint" TEXT NOT NULL,
    "occurrenceCount" INTEGER NOT NULL DEFAULT 1,
    "firstOccurrence" TIMESTAMP(3),
    "lastOccurrence" TIMESTAMP(3),
    "ticketId" TEXT,
    "ticketNumber" TEXT,
    "rawPayload" JSONB NOT NULL DEFAULT '{}',
    "sourceIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "destIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "usernames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hostnames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ruleName" TEXT,
    "ruleId" TEXT,
    "mitreTactics" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mitreTechniques" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "category" TEXT,
    "subcategory" TEXT,
    "closedInSiem" BOOLEAN NOT NULL DEFAULT false,
    "closedInSiemAt" TIMESTAMP(3),
    "siemCloseError" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolvedBy" TEXT,
    "resolution" TEXT,
    "alertTime" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3),
    "webhookId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SlaRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "ticketPriority" "TicketPriority" NOT NULL,
    "customerIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assignmentGroups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "businessHoursConfig" JSONB NOT NULL,
    "nonBusinessHoursConfig" JSONB NOT NULL,
    "businessHours" JSONB NOT NULL DEFAULT '{"workDays":[1,2,3,4,5],"startTime":"09:00","endTime":"18:00","timezone":"Asia/Shanghai","holidays":[]}',
    "escalations" JSONB NOT NULL DEFAULT '[]',
    "notifyOnBreach" BOOLEAN NOT NULL DEFAULT true,
    "notifyBeforeBreach" BOOLEAN NOT NULL DEFAULT true,
    "notifyBeforeBreachMinutes" INTEGER NOT NULL DEFAULT 15,
    "notifyRoles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SlaRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SlaBreach" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "slaRuleId" TEXT NOT NULL,
    "breachedNode" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "breachedAt" TIMESTAMP(3) NOT NULL,
    "delayMinutes" DOUBLE PRECISION NOT NULL,
    "assigneeId" TEXT,
    "assigneeName" TEXT,
    "assignmentGroup" TEXT,
    "escalated" BOOLEAN NOT NULL DEFAULT false,
    "escalatedAt" TIMESTAMP(3),
    "escalationTarget" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SlaBreach_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssignmentRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "strategy" "AssignmentStrategy" NOT NULL,
    "targetGroup" TEXT NOT NULL,
    "fallbackGroups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "skillRequirements" JSONB NOT NULL DEFAULT '[]',
    "respectMaxWip" BOOLEAN NOT NULL DEFAULT true,
    "maxWipOverride" INTEGER,
    "respectWorkSchedule" BOOLEAN NOT NULL DEFAULT true,
    "onlyAvailableUsers" BOOLEAN NOT NULL DEFAULT false,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssignmentRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssignmentHistory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "ticketNumber" TEXT NOT NULL,
    "ruleId" TEXT,
    "ruleName" TEXT,
    "strategy" "AssignmentStrategy" NOT NULL,
    "assignedToId" TEXT NOT NULL,
    "assignedToName" TEXT NOT NULL,
    "assignmentGroup" TEXT NOT NULL,
    "matchedConditions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "candidateScores" JSONB,
    "selectionReason" TEXT NOT NULL,
    "contextSnapshot" JSONB,
    "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
    "manualAssignedBy" TEXT,
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssignmentHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AutomationRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "AutomationRuleStatus" NOT NULL DEFAULT 'DRAFT',
    "trigger" "AutomationTrigger" NOT NULL,
    "triggerConfig" JSONB,
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "actions" JSONB NOT NULL DEFAULT '[]',
    "priority" INTEGER NOT NULL DEFAULT 0,
    "stopOnMatch" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdByName" TEXT,
    "updatedById" TEXT,
    "updatedByName" TEXT,
    "executionCount" INTEGER NOT NULL DEFAULT 0,
    "lastExecutedAt" TIMESTAMP(3),
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RuleExecutionLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "ruleName" TEXT NOT NULL,
    "status" "RuleExecutionStatus" NOT NULL,
    "trigger" TEXT NOT NULL,
    "triggerData" JSONB,
    "actionResults" JSONB NOT NULL DEFAULT '[]',
    "errorMessage" TEXT,
    "executionTimeMs" INTEGER,
    "entityType" TEXT,
    "entityId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RuleExecutionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationChannel" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ChannelType" NOT NULL,
    "webhookUrl" TEXT,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "config" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "createdByName" TEXT,
    "lastTestedAt" TIMESTAMP(3),
    "lastTestResult" BOOLEAN,
    "lastTestError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationChannel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "priority" "NotificationPriority" NOT NULL DEFAULT 'NORMAL',
    "entityType" TEXT,
    "entityId" TEXT,
    "entityNumber" TEXT,
    "actionUrl" TEXT,
    "channels" TEXT[] DEFAULT ARRAY['IN_APP']::TEXT[],
    "channelStatus" JSONB NOT NULL DEFAULT '{}',
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "readAt" TIMESTAMP(3),
    "isArchived" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "channel" "ChannelType" NOT NULL,
    "eventType" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "variables" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationRule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "eventType" TEXT NOT NULL,
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "notifications" JSONB NOT NULL,
    "deduplication" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "provider" "AIProvider" NOT NULL,
    "status" "ConfigStatus" NOT NULL DEFAULT 'INACTIVE',
    "auth" JSONB NOT NULL,
    "modelParams" JSONB NOT NULL,
    "endpoint" JSONB NOT NULL DEFAULT '{}',
    "features" JSONB NOT NULL DEFAULT '{"summaryEnabled":true,"classificationEnabled":true,"threatIntelEnabled":true}',
    "rateLimit" JSONB NOT NULL DEFAULT '{"enabled":true,"maxRequestsPerMinute":60,"maxTokensPerDay":100000}',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "lastTestedAt" TIMESTAMP(3),
    "lastTestResult" JSONB,
    "totalRequestsMade" INTEGER NOT NULL DEFAULT 0,
    "totalTokensUsed" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AIConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIAudit" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT,
    "ticketId" TEXT,
    "alertId" TEXT,
    "operationType" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "systemPrompt" TEXT,
    "response" TEXT NOT NULL,
    "tokensUsed" INTEGER,
    "cost" DOUBLE PRECISION,
    "durationMs" INTEGER NOT NULL,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AIAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SiemConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "platform" "SiemPlatform" NOT NULL,
    "status" "ConfigStatus" NOT NULL DEFAULT 'INACTIVE',
    "connection" JSONB NOT NULL,
    "auth" JSONB NOT NULL,
    "logForwarding" JSONB NOT NULL DEFAULT '{}',
    "healthCheck" JSONB NOT NULL DEFAULT '{"enabled":true,"interval":300}',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "lastTestedAt" TIMESTAMP(3),
    "lastTestResult" JSONB,
    "lastHealthCheckAt" TIMESTAMP(3),
    "lastHealthCheckResult" JSONB,
    "totalEventsSent" INTEGER NOT NULL DEFAULT 0,
    "lastEventSentAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SiemConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpQuery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "ticketId" TEXT,
    "naturalLanguage" TEXT NOT NULL,
    "spl" TEXT NOT NULL,
    "explanation" TEXT,
    "timeRange" JSONB,
    "riskLevel" TEXT,
    "reasoning" TEXT,
    "results" JSONB NOT NULL,
    "executionTime" INTEGER,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT,
    "context" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpQuery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QueryTemplate" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "naturalLanguage" TEXT NOT NULL,
    "splTemplate" TEXT,
    "parameters" JSONB NOT NULL DEFAULT '[]',
    "category" TEXT NOT NULL DEFAULT 'CUSTOM',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" TEXT NOT NULL DEFAULT 'PRIVATE',
    "createdBy" TEXT NOT NULL,
    "teamId" TEXT,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QueryTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuardrailConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "maxTimeRangeHours" INTEGER NOT NULL DEFAULT 24,
    "maxResultCount" INTEGER NOT NULL DEFAULT 1000,
    "queryTimeoutSeconds" INTEGER NOT NULL DEFAULT 30,
    "rateLimitEnabled" BOOLEAN NOT NULL DEFAULT true,
    "maxRequestsPerMinute" INTEGER NOT NULL DEFAULT 10,
    "maxRequestsPerHour" INTEGER NOT NULL DEFAULT 50,
    "maxRequestsPerDay" INTEGER NOT NULL DEFAULT 200,
    "sensitiveFields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "dangerousKeywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedCommands" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "writeOperations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuardrailConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "AssetType" NOT NULL,
    "status" "AssetStatus" NOT NULL DEFAULT 'ACTIVE',
    "criticality" "AssetCriticality" NOT NULL DEFAULT 'MEDIUM',
    "description" TEXT,
    "ipAddresses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hostname" TEXT,
    "macAddress" TEXT,
    "fqdn" TEXT,
    "location" TEXT,
    "datacenter" TEXT,
    "rack" TEXT,
    "owner" TEXT,
    "ownerEmail" TEXT,
    "department" TEXT,
    "operatingSystem" TEXT,
    "osVersion" TEXT,
    "vendor" TEXT,
    "model" TEXT,
    "serialNumber" TEXT,
    "cloudProvider" TEXT,
    "cloudRegion" TEXT,
    "cloudAccountId" TEXT,
    "cloudResourceId" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "customFields" JSONB NOT NULL DEFAULT '{}',
    "vulnerabilityCount" INTEGER NOT NULL DEFAULT 0,
    "openTicketCount" INTEGER NOT NULL DEFAULT 0,
    "alertCount" INTEGER NOT NULL DEFAULT 0,
    "lastScanDate" TIMESTAMP(3),
    "createdById" TEXT,
    "createdByName" TEXT,
    "purchaseDate" TIMESTAMP(3),
    "warrantyExpiry" TIMESTAMP(3),
    "endOfLife" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeArticle" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "content" TEXT NOT NULL,
    "status" "ArticleStatus" NOT NULL DEFAULT 'DRAFT',
    "category" TEXT NOT NULL DEFAULT 'OTHER',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "relatedAlertTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "relatedTicketCategories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdById" TEXT,
    "createdByName" TEXT,
    "updatedById" TEXT,
    "updatedByName" TEXT,
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "helpfulCount" INTEGER NOT NULL DEFAULT 0,
    "notHelpfulCount" INTEGER NOT NULL DEFAULT 0,
    "lastViewedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeArticle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Playbook" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "ArticleStatus" NOT NULL DEFAULT 'DRAFT',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "alertTypes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ticketCategories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "estimatedDuration" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdByName" TEXT,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Playbook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT,
    "userName" TEXT,
    "type" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "description" TEXT,
    "severity" "AuditSeverity" NOT NULL DEFAULT 'INFO',
    "resourceType" TEXT,
    "resourceId" TEXT,
    "resourceName" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "method" TEXT,
    "path" TEXT,
    "statusCode" INTEGER,
    "duration" INTEGER,
    "success" BOOLEAN NOT NULL DEFAULT true,
    "errorMessage" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Favorite" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "FavoriteType" NOT NULL,
    "targetId" TEXT NOT NULL,
    "title" TEXT,
    "description" TEXT,
    "note" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Favorite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Report" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ReportType" NOT NULL,
    "status" "ReportStatus" NOT NULL DEFAULT 'PENDING',
    "format" "ReportFormat" NOT NULL DEFAULT 'PDF',
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "metrics" JSONB,
    "filePath" TEXT,
    "fileSize" INTEGER,
    "downloadUrl" TEXT,
    "generatedById" TEXT,
    "generatedByName" TEXT,
    "generatedAt" TIMESTAMP(3),
    "error" TEXT,
    "recipients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sentByEmail" BOOLEAN NOT NULL DEFAULT false,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SSOConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "providerType" "SSOProviderType" NOT NULL,
    "status" "ConfigStatus" NOT NULL DEFAULT 'INACTIVE',
    "samlConfig" JSONB,
    "oauth2Config" JSONB,
    "ldapConfig" JSONB,
    "autoCreateUser" BOOLEAN NOT NULL DEFAULT true,
    "autoUpdateUser" BOOLEAN NOT NULL DEFAULT true,
    "defaultRole" TEXT NOT NULL DEFAULT 'L1_ANALYST',
    "defaultTeamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedDomains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "roleMapping" JSONB NOT NULL DEFAULT '{}',
    "forceSSO" BOOLEAN NOT NULL DEFAULT false,
    "allowPasswordFallback" BOOLEAN NOT NULL DEFAULT true,
    "bypassUsers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastUsedAt" TIMESTAMP(3),
    "loginCount" INTEGER NOT NULL DEFAULT 0,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SSOConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "key" TEXT NOT NULL,
    "keyPrefix" TEXT NOT NULL,
    "status" "ApiKeyStatus" NOT NULL DEFAULT 'ACTIVE',
    "permissions" TEXT[],
    "expiresAt" TIMESTAMP(3),
    "allowedIps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rateLimit" INTEGER NOT NULL DEFAULT 0,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "lastUsedAt" TIMESTAMP(3),
    "lastUsedIp" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "ConfigStatus" NOT NULL DEFAULT 'ACTIVE',
    "eventTypes" TEXT[],
    "secret" TEXT NOT NULL,
    "signatureAlgorithm" TEXT NOT NULL DEFAULT 'HMAC_SHA256',
    "signatureHeader" TEXT NOT NULL DEFAULT 'X-Webhook-Signature',
    "payloadMapping" JSONB NOT NULL DEFAULT '{}',
    "defaultValues" JSONB NOT NULL DEFAULT '{}',
    "verifySignature" BOOLEAN NOT NULL DEFAULT false,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastRequestAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "lastError" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailConfig" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "ConfigStatus" NOT NULL DEFAULT 'ACTIVE',
    "protocol" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "secure" BOOLEAN NOT NULL DEFAULT true,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "mailbox" TEXT NOT NULL DEFAULT 'INBOX',
    "pollInterval" INTEGER NOT NULL DEFAULT 60,
    "markAsRead" BOOLEAN NOT NULL DEFAULT true,
    "deleteAfterProcess" BOOLEAN NOT NULL DEFAULT false,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "parsing" JSONB NOT NULL DEFAULT '{}',
    "emailsProcessed" INTEGER NOT NULL DEFAULT 0,
    "ticketsCreated" INTEGER NOT NULL DEFAULT 0,
    "lastCheckAt" TIMESTAMP(3),
    "lastEmailAt" TIMESTAMP(3),
    "lastError" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdBy" TEXT,
    "updatedBy" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "License" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "licenseKey" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "customerContact" TEXT,
    "customerEmail" TEXT,
    "issueDate" TIMESTAMP(3) NOT NULL,
    "effectiveDate" TIMESTAMP(3) NOT NULL,
    "expiryDate" TIMESTAMP(3) NOT NULL,
    "licenseType" "LicenseType" NOT NULL,
    "maxUsers" INTEGER NOT NULL DEFAULT 100,
    "maxTicketsPerMonth" INTEGER NOT NULL DEFAULT 10000,
    "maxAlertsPerMonth" INTEGER NOT NULL DEFAULT 50000,
    "enabledModules" TEXT[] DEFAULT ARRAY['tickets', 'alerts', 'siem', 'reports']::TEXT[],
    "featureFlags" JSONB NOT NULL DEFAULT '{}',
    "hardwareId" TEXT NOT NULL,
    "ipWhitelist" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signature" TEXT NOT NULL,
    "publicKey" TEXT,
    "status" "LicenseStatus" NOT NULL DEFAULT 'ACTIVE',
    "activatedAt" TIMESTAMP(3),
    "lastValidatedAt" TIMESTAMP(3),
    "validationCount" INTEGER NOT NULL DEFAULT 0,
    "usageStats" JSONB NOT NULL DEFAULT '{}',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "License_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TicketCounter" (
    "tenantId" TEXT NOT NULL,
    "dateStr" TEXT NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TicketCounter_pkey" PRIMARY KEY ("tenantId","dateStr")
);

-- CreateIndex
CREATE INDEX "Tenant_status_idx" ON "Tenant"("status");

-- CreateIndex
CREATE INDEX "Tenant_type_idx" ON "Tenant"("type");

-- CreateIndex
CREATE INDEX "User_tenantId_role_idx" ON "User"("tenantId", "role");

-- CreateIndex
CREATE INDEX "User_tenantId_status_idx" ON "User"("tenantId", "status");

-- CreateIndex
CREATE INDEX "User_tenantId_isDeleted_isActive_idx" ON "User"("tenantId", "isDeleted", "isActive");

-- CreateIndex
CREATE INDEX "User_tenantId_availableForAssignment_currentWip_idx" ON "User"("tenantId", "availableForAssignment", "currentWip");

-- CreateIndex
CREATE INDEX "User_tenantId_lastAssignedAt_idx" ON "User"("tenantId", "lastAssignedAt");

-- CreateIndex
CREATE UNIQUE INDEX "User_tenantId_email_key" ON "User"("tenantId", "email");

-- CreateIndex
CREATE UNIQUE INDEX "User_tenantId_username_key" ON "User"("tenantId", "username");

-- CreateIndex
CREATE INDEX "Role_tenantId_isSystemRole_idx" ON "Role"("tenantId", "isSystemRole");

-- CreateIndex
CREATE INDEX "Role_tenantId_isDeleted_idx" ON "Role"("tenantId", "isDeleted");

-- CreateIndex
CREATE UNIQUE INDEX "Role_tenantId_name_key" ON "Role"("tenantId", "name");

-- CreateIndex
CREATE INDEX "Team_tenantId_escalationLevel_idx" ON "Team"("tenantId", "escalationLevel");

-- CreateIndex
CREATE INDEX "Team_tenantId_status_idx" ON "Team"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Team_tenantId_code_key" ON "Team"("tenantId", "code");

-- CreateIndex
CREATE INDEX "UserGroup_tenantId_type_idx" ON "UserGroup"("tenantId", "type");

-- CreateIndex
CREATE INDEX "UserGroup_tenantId_isDeleted_idx" ON "UserGroup"("tenantId", "isDeleted");

-- CreateIndex
CREATE UNIQUE INDEX "UserGroup_tenantId_name_key" ON "UserGroup"("tenantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Ticket_ticketNumber_key" ON "Ticket"("ticketNumber");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_status_idx" ON "Ticket"("tenantId", "status");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_priority_idx" ON "Ticket"("tenantId", "priority");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_assigneeId_idx" ON "Ticket"("tenantId", "assigneeId");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_assignmentGroup_idx" ON "Ticket"("tenantId", "assignmentGroup");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_createdAt_idx" ON "Ticket"("tenantId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Ticket_tenantId_status_priority_createdAt_idx" ON "Ticket"("tenantId", "status", "priority", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Ticket_tenantId_isDeleted_status_idx" ON "Ticket"("tenantId", "isDeleted", "status");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_tags_idx" ON "Ticket"("tenantId", "tags");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_category_subcategory_idx" ON "Ticket"("tenantId", "category", "subcategory");

-- CreateIndex
CREATE INDEX "Ticket_tenantId_source_idx" ON "Ticket"("tenantId", "source");

-- CreateIndex
CREATE INDEX "Ticket_alertFingerprint_idx" ON "Ticket"("alertFingerprint");

-- CreateIndex
CREATE INDEX "TicketTimeline_ticketId_createdAt_idx" ON "TicketTimeline"("ticketId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "TicketEscalation_ticketId_idx" ON "TicketEscalation"("ticketId");

-- CreateIndex
CREATE UNIQUE INDEX "TicketRelation_sourceTicketId_targetTicketId_relationType_key" ON "TicketRelation"("sourceTicketId", "targetTicketId", "relationType");

-- CreateIndex
CREATE INDEX "TicketComment_ticketId_createdAt_idx" ON "TicketComment"("ticketId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Attachment_ticketId_idx" ON "Attachment"("ticketId");

-- CreateIndex
CREATE INDEX "TicketTemplate_tenantId_category_idx" ON "TicketTemplate"("tenantId", "category");

-- CreateIndex
CREATE INDEX "TicketTemplate_tenantId_isActive_idx" ON "TicketTemplate"("tenantId", "isActive");

-- CreateIndex
CREATE INDEX "Alert_tenantId_status_idx" ON "Alert"("tenantId", "status");

-- CreateIndex
CREATE INDEX "Alert_tenantId_severity_idx" ON "Alert"("tenantId", "severity");

-- CreateIndex
CREATE INDEX "Alert_tenantId_fingerprint_idx" ON "Alert"("tenantId", "fingerprint");

-- CreateIndex
CREATE INDEX "Alert_tenantId_ticketId_idx" ON "Alert"("tenantId", "ticketId");

-- CreateIndex
CREATE INDEX "Alert_tenantId_alertTime_idx" ON "Alert"("tenantId", "alertTime" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Alert_tenantId_alertId_key" ON "Alert"("tenantId", "alertId");

-- CreateIndex
CREATE UNIQUE INDEX "Alert_externalAlertId_sourcePlatform_key" ON "Alert"("externalAlertId", "sourcePlatform");

-- CreateIndex
CREATE INDEX "SlaRule_tenantId_ticketPriority_isActive_idx" ON "SlaRule"("tenantId", "ticketPriority", "isActive");

-- CreateIndex
CREATE INDEX "SlaRule_tenantId_isDefault_idx" ON "SlaRule"("tenantId", "isDefault");

-- CreateIndex
CREATE INDEX "SlaBreach_tenantId_ticketId_idx" ON "SlaBreach"("tenantId", "ticketId");

-- CreateIndex
CREATE INDEX "SlaBreach_tenantId_breachedAt_idx" ON "SlaBreach"("tenantId", "breachedAt" DESC);

-- CreateIndex
CREATE INDEX "AssignmentRule_tenantId_isActive_priority_idx" ON "AssignmentRule"("tenantId", "isActive", "priority" DESC);

-- CreateIndex
CREATE INDEX "AssignmentRule_tenantId_isDefault_idx" ON "AssignmentRule"("tenantId", "isDefault");

-- CreateIndex
CREATE INDEX "AssignmentHistory_tenantId_ticketId_idx" ON "AssignmentHistory"("tenantId", "ticketId");

-- CreateIndex
CREATE INDEX "AssignmentHistory_tenantId_assignedToId_idx" ON "AssignmentHistory"("tenantId", "assignedToId");

-- CreateIndex
CREATE INDEX "AssignmentHistory_tenantId_assignedAt_idx" ON "AssignmentHistory"("tenantId", "assignedAt" DESC);

-- CreateIndex
CREATE INDEX "AutomationRule_tenantId_status_idx" ON "AutomationRule"("tenantId", "status");

-- CreateIndex
CREATE INDEX "AutomationRule_tenantId_trigger_idx" ON "AutomationRule"("tenantId", "trigger");

-- CreateIndex
CREATE INDEX "AutomationRule_tenantId_priority_idx" ON "AutomationRule"("tenantId", "priority");

-- CreateIndex
CREATE INDEX "RuleExecutionLog_tenantId_ruleId_idx" ON "RuleExecutionLog"("tenantId", "ruleId");

-- CreateIndex
CREATE INDEX "RuleExecutionLog_tenantId_status_idx" ON "RuleExecutionLog"("tenantId", "status");

-- CreateIndex
CREATE INDEX "RuleExecutionLog_tenantId_createdAt_idx" ON "RuleExecutionLog"("tenantId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "NotificationChannel_tenantId_type_idx" ON "NotificationChannel"("tenantId", "type");

-- CreateIndex
CREATE INDEX "NotificationChannel_tenantId_enabled_idx" ON "NotificationChannel"("tenantId", "enabled");

-- CreateIndex
CREATE INDEX "Notification_tenantId_userId_isRead_idx" ON "Notification"("tenantId", "userId", "isRead");

-- CreateIndex
CREATE INDEX "Notification_tenantId_userId_createdAt_idx" ON "Notification"("tenantId", "userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Notification_tenantId_type_idx" ON "Notification"("tenantId", "type");

-- CreateIndex
CREATE INDEX "NotificationTemplate_tenantId_eventType_idx" ON "NotificationTemplate"("tenantId", "eventType");

-- CreateIndex
CREATE INDEX "NotificationTemplate_channel_idx" ON "NotificationTemplate"("channel");

-- CreateIndex
CREATE INDEX "NotificationRule_tenantId_eventType_idx" ON "NotificationRule"("tenantId", "eventType");

-- CreateIndex
CREATE INDEX "NotificationRule_isActive_priority_idx" ON "NotificationRule"("isActive", "priority" DESC);

-- CreateIndex
CREATE INDEX "AIConfig_tenantId_isDeleted_idx" ON "AIConfig"("tenantId", "isDeleted");

-- CreateIndex
CREATE INDEX "AIConfig_tenantId_provider_idx" ON "AIConfig"("tenantId", "provider");

-- CreateIndex
CREATE INDEX "AIConfig_tenantId_isDefault_idx" ON "AIConfig"("tenantId", "isDefault");

-- CreateIndex
CREATE INDEX "AIAudit_tenantId_createdAt_idx" ON "AIAudit"("tenantId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AIAudit_ticketId_createdAt_idx" ON "AIAudit"("ticketId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AIAudit_operationType_createdAt_idx" ON "AIAudit"("operationType", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SiemConfig_tenantId_isDeleted_idx" ON "SiemConfig"("tenantId", "isDeleted");

-- CreateIndex
CREATE INDEX "SiemConfig_tenantId_platform_idx" ON "SiemConfig"("tenantId", "platform");

-- CreateIndex
CREATE INDEX "SiemConfig_tenantId_isDefault_idx" ON "SiemConfig"("tenantId", "isDefault");

-- CreateIndex
CREATE INDEX "McpQuery_tenantId_ticketId_createdAt_idx" ON "McpQuery"("tenantId", "ticketId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "McpQuery_userId_createdAt_idx" ON "McpQuery"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "QueryTemplate_tenantId_createdBy_idx" ON "QueryTemplate"("tenantId", "createdBy");

-- CreateIndex
CREATE INDEX "QueryTemplate_tenantId_visibility_idx" ON "QueryTemplate"("tenantId", "visibility");

-- CreateIndex
CREATE INDEX "QueryTemplate_category_idx" ON "QueryTemplate"("category");

-- CreateIndex
CREATE UNIQUE INDEX "GuardrailConfig_tenantId_key" ON "GuardrailConfig"("tenantId");

-- CreateIndex
CREATE INDEX "Asset_tenantId_status_idx" ON "Asset"("tenantId", "status");

-- CreateIndex
CREATE INDEX "Asset_tenantId_type_idx" ON "Asset"("tenantId", "type");

-- CreateIndex
CREATE INDEX "Asset_tenantId_criticality_idx" ON "Asset"("tenantId", "criticality");

-- CreateIndex
CREATE INDEX "Asset_tenantId_hostname_idx" ON "Asset"("tenantId", "hostname");

-- CreateIndex
CREATE INDEX "Asset_tenantId_tags_idx" ON "Asset"("tenantId", "tags");

-- CreateIndex
CREATE INDEX "KnowledgeArticle_tenantId_status_idx" ON "KnowledgeArticle"("tenantId", "status");

-- CreateIndex
CREATE INDEX "KnowledgeArticle_tenantId_category_idx" ON "KnowledgeArticle"("tenantId", "category");

-- CreateIndex
CREATE INDEX "KnowledgeArticle_tenantId_tags_idx" ON "KnowledgeArticle"("tenantId", "tags");

-- CreateIndex
CREATE INDEX "Playbook_tenantId_status_idx" ON "Playbook"("tenantId", "status");

-- CreateIndex
CREATE INDEX "Playbook_tenantId_alertTypes_idx" ON "Playbook"("tenantId", "alertTypes");

-- CreateIndex
CREATE INDEX "Playbook_tenantId_ticketCategories_idx" ON "Playbook"("tenantId", "ticketCategories");

-- CreateIndex
CREATE INDEX "AuditLog_tenantId_createdAt_idx" ON "AuditLog"("tenantId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_userId_createdAt_idx" ON "AuditLog"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_type_createdAt_idx" ON "AuditLog"("type", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_resourceType_resourceId_idx" ON "AuditLog"("resourceType", "resourceId");

-- CreateIndex
CREATE INDEX "Favorite_userId_tenantId_type_createdAt_idx" ON "Favorite"("userId", "tenantId", "type", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Favorite_userId_tenantId_type_targetId_key" ON "Favorite"("userId", "tenantId", "type", "targetId");

-- CreateIndex
CREATE INDEX "Report_tenantId_type_createdAt_idx" ON "Report"("tenantId", "type", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Report_tenantId_status_idx" ON "Report"("tenantId", "status");

-- CreateIndex
CREATE INDEX "SSOConfig_tenantId_providerType_idx" ON "SSOConfig"("tenantId", "providerType");

-- CreateIndex
CREATE INDEX "SSOConfig_tenantId_status_idx" ON "SSOConfig"("tenantId", "status");

-- CreateIndex
CREATE INDEX "SSOConfig_tenantId_isDeleted_idx" ON "SSOConfig"("tenantId", "isDeleted");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_key_key" ON "ApiKey"("key");

-- CreateIndex
CREATE INDEX "ApiKey_tenantId_status_idx" ON "ApiKey"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ApiKey_tenantId_isDeleted_idx" ON "ApiKey"("tenantId", "isDeleted");

-- CreateIndex
CREATE INDEX "WebhookConfig_tenantId_status_idx" ON "WebhookConfig"("tenantId", "status");

-- CreateIndex
CREATE INDEX "WebhookConfig_tenantId_isDeleted_idx" ON "WebhookConfig"("tenantId", "isDeleted");

-- CreateIndex
CREATE INDEX "EmailConfig_tenantId_status_idx" ON "EmailConfig"("tenantId", "status");

-- CreateIndex
CREATE INDEX "EmailConfig_tenantId_isDeleted_idx" ON "EmailConfig"("tenantId", "isDeleted");

-- CreateIndex
CREATE UNIQUE INDEX "License_licenseKey_key" ON "License"("licenseKey");

-- CreateIndex
CREATE INDEX "License_tenantId_idx" ON "License"("tenantId");

-- CreateIndex
CREATE INDEX "License_status_idx" ON "License"("status");

-- CreateIndex
CREATE INDEX "License_expiryDate_idx" ON "License"("expiryDate");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Role" ADD CONSTRAINT "Role_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserGroup" ADD CONSTRAINT "UserGroup_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ticket" ADD CONSTRAINT "Ticket_closedById_fkey" FOREIGN KEY ("closedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketTimeline" ADD CONSTRAINT "TicketTimeline_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketEscalation" ADD CONSTRAINT "TicketEscalation_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketRelation" ADD CONSTRAINT "TicketRelation_sourceTicketId_fkey" FOREIGN KEY ("sourceTicketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketRelation" ADD CONSTRAINT "TicketRelation_targetTicketId_fkey" FOREIGN KEY ("targetTicketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketComment" ADD CONSTRAINT "TicketComment_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attachment" ADD CONSTRAINT "Attachment_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TicketTemplate" ADD CONSTRAINT "TicketTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlaRule" ADD CONSTRAINT "SlaRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SlaBreach" ADD CONSTRAINT "SlaBreach_slaRuleId_fkey" FOREIGN KEY ("slaRuleId") REFERENCES "SlaRule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentRule" ADD CONSTRAINT "AssignmentRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AutomationRule" ADD CONSTRAINT "AutomationRule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RuleExecutionLog" ADD CONSTRAINT "RuleExecutionLog_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "AutomationRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationChannel" ADD CONSTRAINT "NotificationChannel_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AIConfig" ADD CONSTRAINT "AIConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SiemConfig" ADD CONSTRAINT "SiemConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpQuery" ADD CONSTRAINT "McpQuery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpQuery" ADD CONSTRAINT "McpQuery_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QueryTemplate" ADD CONSTRAINT "QueryTemplate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuardrailConfig" ADD CONSTRAINT "GuardrailConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeArticle" ADD CONSTRAINT "KnowledgeArticle_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Playbook" ADD CONSTRAINT "Playbook_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Favorite" ADD CONSTRAINT "Favorite_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Favorite" ADD CONSTRAINT "Favorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Report" ADD CONSTRAINT "Report_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SSOConfig" ADD CONSTRAINT "SSOConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookConfig" ADD CONSTRAINT "WebhookConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailConfig" ADD CONSTRAINT "EmailConfig_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "License" ADD CONSTRAINT "License_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

