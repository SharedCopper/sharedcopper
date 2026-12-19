CREATE TABLE `ai_credits` (
	`org_id` text NOT NULL,
	`month` text NOT NULL,
	`milli_credits` integer NOT NULL,
	CONSTRAINT `ai_credits_pk` PRIMARY KEY(`org_id`, `month`),
	CONSTRAINT `fk_ai_credits_org_id_organization_id_fk` FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
ALTER TABLE `ai_calls` ADD `milli_credits` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- What was counted in dollars before, at 1 credit = 1 cent (micros / 10,000 credits, kept × 1,000)
UPDATE `ai_calls` SET `milli_credits` = (`micros` + 9) / 10;
--> statement-breakpoint
INSERT INTO `ai_credits` (`org_id`, `month`, `milli_credits`) SELECT `org_id`, `month`, (`micros` + 9) / 10 FROM `ai_spend`;
--> statement-breakpoint
-- An org's own limit: cents, now the same number of credits (null: no limit)
UPDATE `org_quota_overrides` SET `limits` = json_remove(json_set(`limits`, '$.aiCredits', json_extract(`limits`, '$.aiCents')), '$.aiCents') WHERE json_type(`limits`, '$.aiCents') IS NOT NULL;
