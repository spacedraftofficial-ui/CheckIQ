ALTER TABLE `candidate_profiles` ADD COLUMN `experience_level` varchar(16) NULL;--> statement-breakpoint
ALTER TABLE `document_requirements` ADD COLUMN `applies_to` varchar(16) NOT NULL DEFAULT 'ALL';--> statement-breakpoint
ALTER TABLE `document_requirements` ADD COLUMN `allow_not_available` boolean NOT NULL DEFAULT true;--> statement-breakpoint
ALTER TABLE `documents` ADD COLUMN `not_available_reason` varchar(500) NULL;--> statement-breakpoint
UPDATE `document_requirements` dr JOIN `document_categories` c ON c.`id` = dr.`category_id` SET dr.`applies_to` = 'EXPERIENCED' WHERE c.`code` IN ('EMPLOYMENT', 'SALARY') AND dr.`applies_to` = 'ALL';--> statement-breakpoint
UPDATE `document_requirements` dr JOIN `document_categories` c ON c.`id` = dr.`category_id` SET dr.`allow_not_available` = false WHERE c.`code` = 'IDENTITY';
