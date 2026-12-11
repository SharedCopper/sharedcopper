CREATE TABLE `token_settings` (
	`key_id` text PRIMARY KEY,
	`settings` text NOT NULL,
	CONSTRAINT `fk_token_settings_key_id_apikey_id_fk` FOREIGN KEY (`key_id`) REFERENCES `apikey`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `settings` text;--> statement-breakpoint
ALTER TABLE `organization` ADD `agent_review` text;