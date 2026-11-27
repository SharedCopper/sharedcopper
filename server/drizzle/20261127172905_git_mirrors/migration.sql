CREATE TABLE `git_mirrors` (
	`project_id` text PRIMARY KEY,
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
	CONSTRAINT `fk_git_mirrors_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE CASCADE
);
