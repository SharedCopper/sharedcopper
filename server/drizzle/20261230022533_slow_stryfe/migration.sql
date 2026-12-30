CREATE TABLE `repo_links` (
	`id` text PRIMARY KEY,
	`repo_id` text NOT NULL,
	`code_hash` text NOT NULL UNIQUE,
	`role` text NOT NULL,
	`created_by` text,
	`created_at` real NOT NULL,
	`expires_at` real,
	`max_uses` integer,
	`uses` integer DEFAULT 0 NOT NULL,
	CONSTRAINT `fk_repo_links_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_repo_links_created_by_user_id_fk` FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON DELETE SET NULL,
	CONSTRAINT "repo_links_role" CHECK("role" in ('editor', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE `repo_members` (
	`repo_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` real NOT NULL,
	CONSTRAINT `repo_members_pk` PRIMARY KEY(`repo_id`, `user_id`),
	CONSTRAINT `fk_repo_members_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_repo_members_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "repo_members_role" CHECK("role" in ('editor', 'viewer'))
);
--> statement-breakpoint
CREATE INDEX `repo_links_repo` ON `repo_links` (`repo_id`);--> statement-breakpoint
CREATE INDEX `repo_members_user` ON `repo_members` (`user_id`);