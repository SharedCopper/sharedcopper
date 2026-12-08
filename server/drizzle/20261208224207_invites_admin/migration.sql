CREATE TABLE `signup_invites` (
	`id` text PRIMARY KEY,
	`code_hash` text NOT NULL UNIQUE,
	`created_by` text,
	`created_at` real NOT NULL,
	`expires_at` real NOT NULL,
	`uses_left` integer NOT NULL,
	`note` text,
	CONSTRAINT `fk_signup_invites_created_by_user_id_fk` FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
ALTER TABLE `session` ADD `impersonated_by` text;--> statement-breakpoint
ALTER TABLE `user` ADD `role` text;--> statement-breakpoint
ALTER TABLE `user` ADD `banned` integer DEFAULT false;--> statement-breakpoint
ALTER TABLE `user` ADD `ban_reason` text;--> statement-breakpoint
ALTER TABLE `user` ADD `ban_expires` integer;