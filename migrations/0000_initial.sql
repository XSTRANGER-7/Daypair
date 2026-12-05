CREATE TABLE pairs (id TEXT PRIMARY KEY, owner TEXT UNIQUE NOT NULL, partner TEXT UNIQUE, invite TEXT UNIQUE NOT NULL, owner_name TEXT NOT NULL, partner_name TEXT);
--> statement-breakpoint
CREATE TABLE tasks (id TEXT PRIMARY KEY, pair_id TEXT NOT NULL REFERENCES pairs(id), member TEXT NOT NULL, day TEXT NOT NULL, title TEXT NOT NULL, category TEXT NOT NULL, minutes INTEGER NOT NULL, done INTEGER NOT NULL, note TEXT NOT NULL, created INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX tasks_pair_day ON tasks(pair_id, day);
