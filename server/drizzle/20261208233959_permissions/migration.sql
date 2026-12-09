CREATE TABLE `view_states` (
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`state` text NOT NULL,
	`updated_at` real NOT NULL,
	CONSTRAINT `view_states_pk` PRIMARY KEY(`user_id`, `key`),
	CONSTRAINT `fk_view_states_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `organization` ADD `allow_public_repos` integer DEFAULT true;--> statement-breakpoint
ALTER TABLE `organization` ADD `default_visibility` text DEFAULT 'private';