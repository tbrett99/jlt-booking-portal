CREATE TABLE `staff_holiday_requests` (
  `id` int AUTO_INCREMENT NOT NULL,
  `clientRequestId` varchar(36) NOT NULL,
  `requesterId` int NOT NULL,
  `startDate` varchar(10) NOT NULL,
  `endDate` varchar(10) NOT NULL,
  `note` text,
  `status` enum('pending','approved','declined','cancelled') NOT NULL DEFAULT 'pending',
  `version` int NOT NULL DEFAULT 1,
  `decidedById` int,
  `decidedAt` timestamp(3),
  `decisionNote` text,
  `cancelledById` int,
  `cancelledAt` timestamp(3),
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT `staff_holiday_requests_id` PRIMARY KEY (`id`),
  CONSTRAINT `staff_holiday_client_uq` UNIQUE (`clientRequestId`),
  INDEX `staff_holiday_owner_idx` (`requesterId`,`id`),
  INDEX `staff_holiday_dates_idx` (`status`,`startDate`,`endDate`)
);

--> statement-breakpoint
CREATE TABLE `staff_holiday_notifications` (
  `id` int AUTO_INCREMENT NOT NULL,
  `requestId` int NOT NULL,
  `version` int NOT NULL,
  `kind` enum('request','decision','withdrawal','cancellation') NOT NULL,
  `recipientId` int NOT NULL,
  `state` enum('pending','sending','sent','failed','unavailable') NOT NULL DEFAULT 'pending',
  `subject` varchar(255) NOT NULL,
  `bodyHtml` text NOT NULL,
  `payload` json,
  `payloadHash` varchar(64),
  `claimToken` varchar(36),
  `firstAttemptAt` timestamp(3),
  `sentAt` timestamp(3),
  `createdAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT `staff_holiday_notifications_id` PRIMARY KEY (`id`),
  CONSTRAINT `staff_holiday_notification_uq` UNIQUE (`requestId`,`version`,`kind`),
  INDEX `staff_holiday_notification_state_idx` (`state`,`createdAt`),
  CONSTRAINT `staff_holiday_notification_request_fk` FOREIGN KEY (`requestId`) REFERENCES `staff_holiday_requests` (`id`) ON DELETE restrict
);
