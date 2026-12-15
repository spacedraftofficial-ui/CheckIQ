CREATE TABLE IF NOT EXISTS `integration_clients` (
  `id` varchar(36) NOT NULL,
  `name` varchar(120) NOT NULL,
  `key_prefix` varchar(16) NOT NULL,
  `key_hash` varchar(64) NOT NULL,
  `created_by` varchar(36) NULL,
  `created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `rotated_at` timestamp(3) NULL,
  `revoked_at` timestamp(3) NULL,
  `last_used_at` timestamp(3) NULL,
  CONSTRAINT `integration_clients_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_integration_clients_key_hash` UNIQUE(`key_hash`),
  CONSTRAINT `fk_integration_clients_created_by` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `integration_settings` (
  `id` varchar(32) NOT NULL,
  `webhook_url` varchar(500) NULL,
  `secret_current_encrypted` varchar(512) NULL,
  `secret_previous_encrypted` varchar(512) NULL,
  `secret_rotated_at` timestamp(3) NULL,
  `updated_by` varchar(36) NULL,
  `updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT `integration_settings_id` PRIMARY KEY(`id`),
  CONSTRAINT `fk_integration_settings_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON DELETE SET NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `integration_case_links` (
  `case_id` varchar(36) NOT NULL,
  `external_ref` varchar(128) NULL,
  `source` varchar(16) NOT NULL,
  `sync_version` int NOT NULL DEFAULT 0,
  `closed_reason` varchar(32) NULL,
  `closed_note` varchar(1000) NULL,
  `created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT `integration_case_links_case_id` PRIMARY KEY(`case_id`),
  CONSTRAINT `uq_integration_case_links_ref` UNIQUE(`external_ref`),
  CONSTRAINT `fk_integration_case_links_case` FOREIGN KEY (`case_id`) REFERENCES `bgv_cases`(`id`) ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX `ix_integration_case_links_updated` ON `integration_case_links` (`updated_at`, `case_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `integration_outbox` (
  `id` varchar(36) NOT NULL,
  `case_id` varchar(36) NULL,
  `event_type` varchar(40) NOT NULL,
  `payload` json NOT NULL,
  `status` varchar(16) NOT NULL DEFAULT 'PENDING',
  `attempts` int NOT NULL DEFAULT 0,
  `next_attempt_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `locked_until` timestamp(3) NULL,
  `last_error` varchar(1000) NULL,
  `last_status_code` int NULL,
  `delivered_at` timestamp(3) NULL,
  `created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT `integration_outbox_id` PRIMARY KEY(`id`),
  CONSTRAINT `fk_integration_outbox_case` FOREIGN KEY (`case_id`) REFERENCES `bgv_cases`(`id`) ON DELETE SET NULL
);--> statement-breakpoint
CREATE INDEX `ix_integration_outbox_due` ON `integration_outbox` (`status`, `next_attempt_at`);--> statement-breakpoint
CREATE INDEX `ix_integration_outbox_case` ON `integration_outbox` (`case_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `candidate_invites` (
  `id` varchar(36) NOT NULL,
  `user_id` varchar(36) NOT NULL,
  `case_id` varchar(36) NULL,
  `token_hash` varchar(64) NOT NULL,
  `expires_at` timestamp(3) NOT NULL,
  `used_at` timestamp(3) NULL,
  `created_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT `candidate_invites_id` PRIMARY KEY(`id`),
  CONSTRAINT `uq_candidate_invites_token` UNIQUE(`token_hash`),
  CONSTRAINT `fk_candidate_invites_user` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_candidate_invites_case` FOREIGN KEY (`case_id`) REFERENCES `bgv_cases`(`id`) ON DELETE SET NULL
);--> statement-breakpoint
CREATE INDEX `ix_candidate_invites_user` ON `candidate_invites` (`user_id`);
