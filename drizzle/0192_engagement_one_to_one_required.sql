ALTER TABLE `agent_engagement_cases`
  MODIFY COLUMN `status` ENUM('active','waiting','monitoring','closed','one_to_one_required') NOT NULL DEFAULT 'active';
