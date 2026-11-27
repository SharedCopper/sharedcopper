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
	`project` text,
	`trash` text
);
--> statement-breakpoint
CREATE TABLE `git_commits` (
	`project_id` text NOT NULL,
	`n` integer NOT NULL,
	`sha` text NOT NULL,
	`schematic` integer NOT NULL,
	`board` integer,
	`imports` integer NOT NULL,
	`kind` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `git_commits_pk` PRIMARY KEY(`project_id`, `n`),
	CONSTRAINT `fk_git_commits_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `git_push_pending` (
	`project_id` text PRIMARY KEY,
	`sha` text NOT NULL,
	`schematic` integer NOT NULL,
	`board` integer,
	`imports` integer NOT NULL,
	`kind` text NOT NULL,
	`at` real NOT NULL,
	CONSTRAINT `fk_git_push_pending_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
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
	CONSTRAINT `fk_imports_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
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
	CONSTRAINT `fk_project_files_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY,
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
	`trash` text
);
--> statement-breakpoint
CREATE TABLE `server_state` (
	`key` text PRIMARY KEY,
	`value` text NOT NULL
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
CREATE INDEX `git_commits_sha` ON `git_commits` (`project_id`,`sha`);