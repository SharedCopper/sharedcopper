CREATE TABLE `org_library_files` (
	`org_id` text NOT NULL,
	`path` text NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer NOT NULL,
	`updated_at` real NOT NULL,
	CONSTRAINT `org_library_files_pk` PRIMARY KEY(`org_id`, `path`),
	CONSTRAINT `fk_org_library_files_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
