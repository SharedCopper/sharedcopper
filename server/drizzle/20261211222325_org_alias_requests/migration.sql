CREATE TABLE `org_alias_requests` (
	`org_id` text NOT NULL,
	`slug` text NOT NULL,
	`requested_by` text,
	`created_at` real NOT NULL,
	CONSTRAINT `org_alias_requests_pk` PRIMARY KEY(`org_id`, `slug`),
	CONSTRAINT `fk_org_alias_requests_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_org_alias_requests_requested_by_user_id_fk` FOREIGN KEY (`requested_by`) REFERENCES `user`(`id`) ON DELETE SET NULL
);
