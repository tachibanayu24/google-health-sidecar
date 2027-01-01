CREATE TABLE smoking_events (
  id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL,
  occurred_at INTEGER,
  date TEXT
);
CREATE INDEX smoking_by_date ON smoking_events(date, occurred_at);
