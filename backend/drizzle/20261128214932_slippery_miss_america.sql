PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_bug_reports` (
	`created_at` integer NOT NULL,
	`description` text NOT NULL,
	`email` text,
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text DEFAULT 'bug' NOT NULL,
	`metadata` text,
	`status` text DEFAULT 'open' NOT NULL,
	`superseded_by_id` integer,
	`title` text NOT NULL,
	`updated_at` integer NOT NULL,
	`user_id` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`superseded_by_id`) REFERENCES `bug_reports`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chk_bug_reports_kind" CHECK("__new_bug_reports"."kind" in ('bug', 'feature')),
	CONSTRAINT "chk_bug_reports_status" CHECK("__new_bug_reports"."status" in ('open', 'in_progress', 'resolved', 'closed')),
	CONSTRAINT "chk_bug_reports_metadata_json" CHECK(json_valid("__new_bug_reports"."metadata"))
);
--> statement-breakpoint
INSERT INTO `__new_bug_reports`("created_at", "description", "email", "id", "kind", "metadata", "status", "superseded_by_id", "title", "updated_at", "user_id") SELECT "created_at", "description", "email", "id", "kind", "metadata", "status", "superseded_by_id", "title", "updated_at", "user_id" FROM `bug_reports`;--> statement-breakpoint
DROP TABLE `bug_reports`;--> statement-breakpoint
ALTER TABLE `__new_bug_reports` RENAME TO `bug_reports`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `idx_bug_reports_user_id` ON `bug_reports` (`user_id`);--> statement-breakpoint
CREATE INDEX `idx_bug_reports_status` ON `bug_reports` (`status`);--> statement-breakpoint
CREATE INDEX `idx_bug_reports_created_at` ON `bug_reports` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_bug_reports_superseded_by_id` ON `bug_reports` (`superseded_by_id`);