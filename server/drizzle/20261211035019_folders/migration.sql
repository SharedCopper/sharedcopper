CREATE TABLE `folder_members` (
	`folder_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` real NOT NULL,
	CONSTRAINT `folder_members_pk` PRIMARY KEY(`folder_id`, `user_id`),
	CONSTRAINT `fk_folder_members_folder_id_folders_id_fk` FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_folder_members_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE,
	CONSTRAINT "folder_members_role" CHECK("role" in ('owner', 'editor', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE `folders` (
	`id` text PRIMARY KEY,
	`org_id` text NOT NULL,
	`parent_id` text,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`settings` text,
	`created_at` real NOT NULL,
	`created_by` text,
	CONSTRAINT `fk_folders_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_folders_parent_id_folders_id_fk` FOREIGN KEY (`parent_id`) REFERENCES `folders`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `fk_folders_created_by_user_id_fk` FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `route_redirects` (
	`path` text PRIMARY KEY,
	`repo_id` text,
	`folder_id` text,
	`created_at` real NOT NULL,
	CONSTRAINT `fk_route_redirects_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_route_redirects_folder_id_folders_id_fk` FOREIGN KEY (`folder_id`) REFERENCES `folders`(`id`) ON DELETE CASCADE,
	CONSTRAINT "route_redirects_one_target" CHECK(("repo_id" is null) <> ("folder_id" is null))
);
--> statement-breakpoint
ALTER TABLE `repos` ADD `folder_id` text REFERENCES folders(id) ON DELETE RESTRICT;--> statement-breakpoint
DROP INDEX `repos_org_slug`;--> statement-breakpoint
CREATE INDEX `folder_members_user` ON `folder_members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `folders_parent_slug` ON `folders` (`org_id`,coalesce("parent_id", ''),`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `repos_parent_slug` ON `repos` (`org_id`,coalesce("folder_id", ''),`slug`);--> statement-breakpoint
-- The repos' old names (repo_slug_redirects) become paths (hand-written: drizzle-kit moves no data)
INSERT INTO `route_redirects` (`path`, `repo_id`, `folder_id`, `created_at`) SELECT `org_slug` || '/' || `repo_slug`, `repo_id`, NULL, `created_at` FROM `repo_slug_redirects`;--> statement-breakpoint
DROP TABLE `repo_slug_redirects`;