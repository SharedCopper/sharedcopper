CREATE TABLE `user_library_files` (
	`user_id` text NOT NULL,
	`path` text NOT NULL,
	`sha256` text NOT NULL,
	`bytes` integer NOT NULL,
	`updated_at` real NOT NULL,
	CONSTRAINT `user_library_files_pk` PRIMARY KEY(`user_id`, `path`),
	CONSTRAINT `fk_user_library_files_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
