CREATE TABLE `org_slug_aliases` (
	`slug` text PRIMARY KEY,
	`org_id` text NOT NULL,
	`created_at` real NOT NULL,
	CONSTRAINT `fk_org_slug_aliases_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `org_slug_aliases_org` ON `org_slug_aliases` (`org_id`);