CREATE TABLE `job_time` (
	`org_id` text NOT NULL,
	`month` text NOT NULL,
	`ms` real NOT NULL,
	CONSTRAINT `job_time_pk` PRIMARY KEY(`org_id`, `month`),
	CONSTRAINT `fk_job_time_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `org_quota_overrides` (
	`org_id` text PRIMARY KEY,
	`limits` text NOT NULL,
	`at` real NOT NULL,
	`by` text,
	CONSTRAINT `fk_org_quota_overrides_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_org_quota_overrides_by_user_id_fk` FOREIGN KEY (`by`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
