CREATE TABLE `feedback` (
	`id` text PRIMARY KEY,
	`user_id` text,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	`page` text NOT NULL,
	`picks` text NOT NULL,
	`metadata` text NOT NULL,
	`screenshots` text NOT NULL,
	`file_name` text,
	`file_size` integer,
	`created_at` real NOT NULL,
	`status` text NOT NULL,
	`upstream` text NOT NULL,
	`upstream_reply` integer NOT NULL,
	`upstream_attempts` integer NOT NULL,
	`upstream_next` real,
	`upstream_error` text,
	`upstream_id` text,
	CONSTRAINT `fk_feedback_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX `feedback_created` ON `feedback` (`created_at`);--> statement-breakpoint
CREATE INDEX `feedback_upstream` ON `feedback` (`upstream`,`upstream_next`);--> statement-breakpoint
CREATE INDEX `feedback_user` ON `feedback` (`user_id`,`created_at`);