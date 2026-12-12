CREATE TABLE "videos" (
	"id" text PRIMARY KEY,
	"title" text NOT NULL,
	"sort_time" bigint NOT NULL,
	"removed" boolean DEFAULT false NOT NULL
);
