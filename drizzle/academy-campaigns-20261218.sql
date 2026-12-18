-- MANUAL, ADDITIVE ONLY. Apply to the intended database after review.
-- Creates three empty separate tables. No existing data, journal, assignments,
-- notifications, Momentum rules or ledger entries are changed.
CREATE TABLE `academy_action_campaigns` (
  `id` int NOT NULL AUTO_INCREMENT,
  `title` varchar(255) NOT NULL,
  `description` text NOT NULL,
  `startsAt` timestamp NOT NULL,
  `endsAt` timestamp NOT NULL,
  `status` enum('draft','published','archived') NOT NULL DEFAULT 'draft',
  `createdById` int NOT NULL,
  `updatedById` int NOT NULL,
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `academy_campaign_status_dates_idx` (`status`,`startsAt`,`endsAt`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `academy_action_campaign_items` (
  `id` int NOT NULL AUTO_INCREMENT,
  `campaignId` int NOT NULL,
  `actionCode` varchar(100) NOT NULL,
  `planId` int NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `academy_campaign_item_code_unique` (`campaignId`,`actionCode`),
  UNIQUE KEY `academy_campaign_item_plan_unique` (`planId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE `academy_action_campaign_members` (
  `id` int NOT NULL AUTO_INCREMENT,
  `campaignId` int NOT NULL,
  `agentId` int NOT NULL,
  `joinedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `academy_campaign_member_unique` (`campaignId`,`agentId`),
  KEY `academy_campaign_member_agent_idx` (`agentId`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
