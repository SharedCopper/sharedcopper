CREATE TABLE `terms_acceptances` (
	`user_id` text NOT NULL,
	`terms` text NOT NULL,
	`privacy` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `terms_acceptances_pk` PRIMARY KEY(`user_id`, `terms`, `privacy`),
	CONSTRAINT `fk_terms_acceptances_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `organization` ADD `ai_training` integer DEFAULT true;