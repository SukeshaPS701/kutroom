import { bigint, boolean, pgTable, text } from "drizzle-orm/pg-core";

export const videos = pgTable("videos", {
  id: text().primaryKey(),
  title: text().notNull(),
  t: bigint("sort_time", { mode: "number" }).notNull(),
  removed: boolean().notNull().default(false),
});
