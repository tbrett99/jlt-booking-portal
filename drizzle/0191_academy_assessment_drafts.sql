CREATE TABLE `academy_assessment_drafts` (
  `draftId` varchar(36) NOT NULL,
  `enrollmentId` int NOT NULL,
  `lessonId` int NOT NULL,
  `revision` int NOT NULL DEFAULT 0,
  `status` enum('active','submitted','released') NOT NULL DEFAULT 'active',
  `answers` json NOT NULL,
  `startedAt` timestamp NOT NULL,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `submittedAttemptId` int NULL,
  PRIMARY KEY (`draftId`),
  UNIQUE KEY `academy_assessment_drafts_enrollment_unique` (`enrollmentId`),
  KEY `academy_assessment_drafts_status_updated_idx` (`status`, `updatedAt`)
) ENGINE=InnoDB;
