CREATE TABLE `ai_calls` (
	`id` integer PRIMARY KEY AUTOINCREMENT,
	`at` real NOT NULL,
	`user_id` text,
	`org_id` text,
	`doc` text,
	`feature` text NOT NULL,
	`conversation` text,
	`model` text NOT NULL,
	`served` text NOT NULL,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`cache_write_tokens` integer NOT NULL,
	`cache_read_tokens` integer NOT NULL,
	`micros` integer NOT NULL,
	`provider_id` text,
	CONSTRAINT `fk_ai_calls_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT `fk_ai_calls_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `ai_spend` (
	`org_id` text NOT NULL,
	`month` text NOT NULL,
	`micros` integer NOT NULL,
	CONSTRAINT `ai_spend_pk` PRIMARY KEY(`org_id`, `month`),
	CONSTRAINT `fk_ai_spend_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `ai_calls_at` ON `ai_calls` (`at`);--> statement-breakpoint
CREATE INDEX `ai_calls_org` ON `ai_calls` (`org_id`,`at`);