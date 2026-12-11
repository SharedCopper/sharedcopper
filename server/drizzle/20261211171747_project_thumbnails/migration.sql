CREATE TABLE `project_thumbnail_choices` (
	`project_id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`image_sha256` text,
	`image_type` text,
	`at` real NOT NULL,
	`by` text,
	CONSTRAINT `fk_project_thumbnail_choices_project_id_kicad_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `kicad_projects`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `project_thumbnails` (
	`project_id` text NOT NULL,
	`kind` text NOT NULL,
	`shows` text NOT NULL,
	`version` integer NOT NULL,
	`sha256` text NOT NULL,
	`schematic` integer NOT NULL,
	`board` integer,
	`at` real NOT NULL,
	CONSTRAINT `project_thumbnails_pk` PRIMARY KEY(`project_id`, `kind`),
	CONSTRAINT `fk_project_thumbnails_project_id_kicad_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `kicad_projects`(`id`) ON DELETE CASCADE
);
