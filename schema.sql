CREATE TABLE `chat` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`uid` text NOT NULL,
	`message` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `recent` ON `chat` (`uid`,`at`);--> statement-breakpoint
CREATE TABLE `deliveries` (
	`seq` integer PRIMARY KEY NOT NULL,
	`game` integer NOT NULL,
	`at` integer NOT NULL,
	`data` text NOT NULL,
	`ai` text
);
--> statement-breakpoint
CREATE INDEX `game_seq` ON `deliveries` (`game`,`seq`);--> statement-breakpoint
CREATE TABLE `picks` (
	`uid` text NOT NULL,
	`game` integer NOT NULL,
	`innings` integer NOT NULL,
	`over` integer NOT NULL,
	`bucket` text NOT NULL,
	`points` integer,
	`runs` integer,
	PRIMARY KEY(`uid`, `game`, `innings`, `over`)
);
--> statement-breakpoint
CREATE INDEX `open_picks` ON `picks` (`points`,`game`,`innings`,`over`);--> statement-breakpoint
CREATE TABLE `reports` (
	`game` integer NOT NULL,
	`innings` integer NOT NULL,
	`summary` text NOT NULL,
	PRIMARY KEY(`game`, `innings`)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`digest` text PRIMARY KEY NOT NULL,
	`uid` text NOT NULL,
	`expires` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `timeline` (
	`id` integer PRIMARY KEY NOT NULL,
	`origin` integer NOT NULL,
	`extra` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fans` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`salt` text NOT NULL,
	`hash` text NOT NULL,
	`role` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `fans_email_unique` ON `fans` (`email`);