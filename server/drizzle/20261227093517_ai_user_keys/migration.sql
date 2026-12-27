CREATE TABLE `ai_user_keys` (
	`user_id` text PRIMARY KEY,
	`sealed` text NOT NULL,
	`end` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `fk_ai_user_keys_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `ai_calls` ADD `own_key` integer DEFAULT false NOT NULL;