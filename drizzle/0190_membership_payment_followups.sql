-- Payment chasing only: creates two empty separate tables.
-- Does not change payment balances, Direct Debits, fees, access, or existing records.
-- Do not replace existing tables. If either already exists, stop and report the error.
CREATE TABLE `membership_payment_followups` (
  `userId` int NOT NULL,
  `version` int NOT NULL DEFAULT 1,
  `ownerId` int NULL,
  `status` varchar(30) NOT NULL,
  `nextAction` varchar(500) NULL,
  `nextFollowUpDate` varchar(10) NULL,
  `promisedDate` varchar(10) NULL,
  `noResponseCount` int NOT NULL DEFAULT 0,
  `contactCount` int NOT NULL DEFAULT 0,
  `lastContactAt` timestamp(3) NULL,
  `lastSummary` varchar(500) NULL,
  `closedAt` timestamp(3) NULL,
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`userId`),
  KEY `payment_followup_status_due_idx` (`status`, `nextFollowUpDate`),
  KEY `payment_followup_owner_status_idx` (`ownerId`, `status`)
);

CREATE TABLE `membership_payment_followup_history` (
  `id` int NOT NULL AUTO_INCREMENT,
  `userId` int NOT NULL,
  `requestId` varchar(36) NOT NULL,
  `version` int NOT NULL,
  `actorId` int NOT NULL,
  `actorName` varchar(255) NOT NULL,
  `kind` varchar(20) NOT NULL,
  `channel` varchar(20) NULL,
  `occurredAt` timestamp(3) NULL,
  `note` text NOT NULL,
  `status` varchar(30) NOT NULL,
  `ownerId` int NULL,
  `nextAction` varchar(500) NULL,
  `nextFollowUpDate` varchar(10) NULL,
  `promisedDate` varchar(10) NULL,
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE KEY `membership_payment_followup_history_requestId_unique` (`requestId`),
  KEY `payment_followup_history_user_idx` (`userId`, `id`)
);

-- Staff-summary tracking only: creates two empty separate tables.
-- Does not enable or schedule emails, send messages, or change financial records.
-- Do not replace existing tables. If either already exists, stop and report the error.
CREATE TABLE `membership_payment_followup_digest_settings` (
  `id` int NOT NULL,
  `enabled` boolean NOT NULL DEFAULT false,
  `schedule_cron_task_uid` varchar(65) NULL,
  `configuredById` int NULL,
  `configuredAt` timestamp NULL,
  `lastRunAt` timestamp NULL,
  `lastSuccessAt` timestamp NULL,
  `lastError` varchar(500) NULL,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `payment_followup_digest_cron_idx` (`schedule_cron_task_uid`)
);

CREATE TABLE `membership_payment_followup_digest_deliveries` (
  `id` int NOT NULL AUTO_INCREMENT,
  `digestDate` varchar(10) NOT NULL,
  `recipientId` int NOT NULL,
  `recipientEmail` varchar(320) NOT NULL,
  `kind` varchar(20) NOT NULL,
  `status` varchar(20) NOT NULL,
  `attempts` int NOT NULL DEFAULT 0,
  `lockToken` varchar(64) NULL,
  `lockedUntil` timestamp NULL,
  `lastError` varchar(500) NULL,
  `acceptedAt` timestamp NULL,
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `payment_followup_digest_daily_unique` (`digestDate`, `recipientId`, `kind`)
);
