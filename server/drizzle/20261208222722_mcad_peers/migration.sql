CREATE TABLE `mcad_ids` (
	`peer` text NOT NULL,
	`object` text NOT NULL,
	`external` text NOT NULL,
	`sequence` integer NOT NULL,
	CONSTRAINT `mcad_ids_pk` PRIMARY KEY(`peer`, `object`),
	CONSTRAINT `fk_mcad_ids_peer_mcad_peers_id_fk` FOREIGN KEY (`peer`) REFERENCES `mcad_peers`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mcad_messages` (
	`peer` text NOT NULL,
	`n` integer NOT NULL,
	`direction` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`seq` integer NOT NULL,
	`at` real NOT NULL,
	`by` text,
	`answers` integer,
	`summary` text NOT NULL,
	`blob` text NOT NULL,
	CONSTRAINT `mcad_messages_pk` PRIMARY KEY(`peer`, `n`),
	CONSTRAINT `fk_mcad_messages_peer_mcad_peers_id_fk` FOREIGN KEY (`peer`) REFERENCES `mcad_peers`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `mcad_peers` (
	`id` text PRIMARY KEY,
	`board` text NOT NULL,
	`name` text NOT NULL,
	`format` text NOT NULL,
	`created_at` real NOT NULL,
	`created_by` text,
	`last_seen` real,
	`synced_seq` integer,
	CONSTRAINT `fk_mcad_peers_board_boards_id_fk` FOREIGN KEY (`board`) REFERENCES `boards`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `mcad_ids_external` ON `mcad_ids` (`peer`,`external`);--> statement-breakpoint
CREATE INDEX `mcad_peers_board` ON `mcad_peers` (`board`);