CREATE TABLE `boards` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`title` text,
	`created_at` real NOT NULL,
	`uploaded_by` text,
	`file_version` integer,
	`generator_version` text,
	`has_pro` integer NOT NULL,
	`bytes` integer NOT NULL,
	`repo_id` text NOT NULL,
	`project` text,
	`trash` text,
	CONSTRAINT `fk_boards_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `git_commits` (
	`repo_id` text NOT NULL,
	`branch` text NOT NULL,
	`n` integer NOT NULL,
	`sha` text NOT NULL,
	`schematic` integer NOT NULL,
	`board` integer,
	`imports` integer NOT NULL,
	`kind` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `git_commits_pk` PRIMARY KEY(`repo_id`, `branch`, `n`),
	CONSTRAINT `fk_git_commits_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `git_mirrors` (
	`repo_id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`repo` text,
	`url` text,
	`username` text,
	`secret` text,
	`branch` text NOT NULL,
	`created_at` real NOT NULL,
	`created_by` text,
	`last_attempt` real,
	`last_ok` real,
	`status` text,
	CONSTRAINT `fk_git_mirrors_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `git_push_pending` (
	`repo_id` text NOT NULL,
	`branch` text NOT NULL,
	`sha` text NOT NULL,
	`schematic` integer NOT NULL,
	`board` integer,
	`imports` integer NOT NULL,
	`kind` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `git_push_pending_pk` PRIMARY KEY(`repo_id`, `branch`),
	CONSTRAINT `fk_git_push_pending_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `import_files` (
	`project_id` text NOT NULL,
	`n` integer NOT NULL,
	`idx` integer NOT NULL,
	`path` text NOT NULL,
	`kind` text NOT NULL,
	`action` text NOT NULL,
	`sha256` text,
	`bytes` integer,
	`previous` text,
	CONSTRAINT `import_files_pk` PRIMARY KEY(`project_id`, `n`, `idx`),
	CONSTRAINT `fk_import_files_project_id_n_imports_project_id_n_fk` FOREIGN KEY (`project_id`,`n`) REFERENCES `imports`(`project_id`,`n`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `imports` (
	`project_id` text NOT NULL,
	`n` integer NOT NULL,
	`at` real NOT NULL,
	`author` text NOT NULL,
	`source` text,
	`base` text NOT NULL,
	`force` integer NOT NULL,
	`versions` text NOT NULL,
	`seqs_before` text NOT NULL,
	CONSTRAINT `imports_pk` PRIMARY KEY(`project_id`, `n`),
	CONSTRAINT `fk_imports_project_id_kicad_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `kicad_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `project_files` (
	`project_id` text NOT NULL,
	`path` text NOT NULL,
	`ord` integer NOT NULL,
	`kind` text NOT NULL,
	`bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	CONSTRAINT `project_files_pk` PRIMARY KEY(`project_id`, `path`),
	CONSTRAINT `fk_project_files_project_id_kicad_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `kicad_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `kicad_projects` (
	`id` text PRIMARY KEY,
	`repo_id` text NOT NULL,
	`dir_path` text NOT NULL,
	`name` text NOT NULL,
	`title` text,
	`created_at` real NOT NULL,
	`uploaded_by` text,
	`root` text NOT NULL,
	`skipped` text NOT NULL,
	`sheets` text NOT NULL,
	`file_version` integer,
	`generator_version` text,
	`board` text,
	`trash` text,
	CONSTRAINT `fk_kicad_projects_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `repo_refs` (
	`repo_id` text NOT NULL,
	`ref_name` text NOT NULL,
	`sha` text NOT NULL,
	`kind` text NOT NULL,
	CONSTRAINT `repo_refs_pk` PRIMARY KEY(`repo_id`, `ref_name`),
	CONSTRAINT `fk_repo_refs_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `repo_slug_redirects` (
	`org_slug` text NOT NULL,
	`repo_slug` text NOT NULL,
	`repo_id` text NOT NULL,
	`created_at` real NOT NULL,
	CONSTRAINT `repo_slug_redirects_pk` PRIMARY KEY(`org_slug`, `repo_slug`),
	CONSTRAINT `fk_repo_slug_redirects_repo_id_repos_id_fk` FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `repos` (
	`id` text PRIMARY KEY,
	`org_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`visibility` text NOT NULL,
	`default_branch` text NOT NULL,
	`mirror_merge_policy` text NOT NULL,
	`manifest` text,
	`created_at` real NOT NULL,
	`created_by` text,
	`trash` text,
	CONSTRAINT `fk_repos_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE RESTRICT,
	CONSTRAINT `fk_repos_created_by_user_id_fk` FOREIGN KEY (`created_by`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE TABLE `trash` (
	`folder` text PRIMARY KEY,
	`at` text NOT NULL,
	`deleted` text NOT NULL,
	`dirs` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `version_names` (
	`doc` text NOT NULL,
	`seq` integer NOT NULL,
	`name` text NOT NULL,
	`by` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `version_names_pk` PRIMARY KEY(`doc`, `seq`)
);
--> statement-breakpoint
CREATE TABLE `account` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_account_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `apikey` (
	`id` text PRIMARY KEY,
	`config_id` text DEFAULT 'default' NOT NULL,
	`name` text,
	`start` text,
	`reference_id` text NOT NULL,
	`prefix` text,
	`key` text NOT NULL,
	`refill_interval` integer,
	`refill_amount` integer,
	`last_refill_at` integer,
	`enabled` integer DEFAULT true,
	`rate_limit_enabled` integer DEFAULT true,
	`rate_limit_time_window` integer DEFAULT 86400000,
	`rate_limit_max` integer DEFAULT 10,
	`request_count` integer DEFAULT 0,
	`remaining` integer,
	`last_request` integer,
	`expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`permissions` text,
	`metadata` text
);
--> statement-breakpoint
CREATE TABLE `invitation` (
	`id` text PRIMARY KEY,
	`organization_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`inviter_id` text NOT NULL,
	CONSTRAINT `fk_invitation_organization_id_organization_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_invitation_inviter_id_user_id_fk` FOREIGN KEY (`inviter_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `member` (
	`id` text PRIMARY KEY,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT `fk_member_organization_id_organization_id_fk` FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_member_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `organization` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`slug` text NOT NULL UNIQUE,
	`logo` text,
	`created_at` integer NOT NULL,
	`metadata` text,
	`personal_of` text
);
--> statement-breakpoint
CREATE TABLE `passkey` (
	`id` text PRIMARY KEY,
	`name` text,
	`public_key` text NOT NULL,
	`user_id` text NOT NULL,
	`credential_id` text NOT NULL,
	`counter` integer NOT NULL,
	`device_type` text NOT NULL,
	`backed_up` integer NOT NULL,
	`transports` text,
	`created_at` integer,
	`aaguid` text,
	CONSTRAINT `fk_passkey_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL UNIQUE,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	`active_organization_id` text,
	CONSTRAINT `fk_session_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`email` text NOT NULL UNIQUE,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`login` text
);
--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `git_commits_sha` ON `git_commits` (`repo_id`,`sha`);--> statement-breakpoint
CREATE UNIQUE INDEX `repos_org_slug` ON `repos` (`org_id`,`slug`);--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE INDEX `apikey_configId_idx` ON `apikey` (`config_id`);--> statement-breakpoint
CREATE INDEX `apikey_referenceId_idx` ON `apikey` (`reference_id`);--> statement-breakpoint
CREATE INDEX `apikey_key_idx` ON `apikey` (`key`);--> statement-breakpoint
CREATE INDEX `invitation_organizationId_idx` ON `invitation` (`organization_id`);--> statement-breakpoint
CREATE INDEX `invitation_email_idx` ON `invitation` (`email`);--> statement-breakpoint
CREATE INDEX `member_organizationId_idx` ON `member` (`organization_id`);--> statement-breakpoint
CREATE INDEX `member_userId_idx` ON `member` (`user_id`);--> statement-breakpoint
CREATE INDEX `passkey_userId_idx` ON `passkey` (`user_id`);--> statement-breakpoint
CREATE INDEX `passkey_credentialID_idx` ON `passkey` (`credential_id`);--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);