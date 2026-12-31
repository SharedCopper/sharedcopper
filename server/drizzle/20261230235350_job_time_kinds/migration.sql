CREATE TABLE `job_time_kinds` (
	`org_id` text NOT NULL,
	`month` text NOT NULL,
	`kind` text NOT NULL,
	`ms` real NOT NULL,
	CONSTRAINT `job_time_kinds_pk` PRIMARY KEY(`org_id`, `month`, `kind`),
	CONSTRAINT `fk_job_time_kinds_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
