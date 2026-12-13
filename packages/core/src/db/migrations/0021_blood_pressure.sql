-- 血圧の手入力ログ(家庭用血圧計の測定値。UI と MCP の両方から記録)。
-- GH API(v4)に血圧 dataType が無い(docs/gh-datatypes.md)ため D1 ローカルのみ:
-- GH へ push せず gh_sync_state にも登録しない(routines / weekly_reports と同じ WRITE_LOCAL)。
-- 1日に複数回測る(朝/晩・連続2回)のが普通なので日付に一意制約は置かない。二重記録は client_request_id で防ぐ。
CREATE TABLE blood_pressure_logs (
  id                TEXT PRIMARY KEY,
  date              TEXT NOT NULL,                    -- JST 'YYYY-MM-DD'(measured_at の JST 日付)
  measured_at       INTEGER NOT NULL,                 -- Unix 秒
  systolic_mmhg     INTEGER NOT NULL CHECK (systolic_mmhg  BETWEEN 50 AND 300),
  diastolic_mmhg    INTEGER NOT NULL CHECK (diastolic_mmhg BETWEEN 30 AND 200),
  pulse_bpm         INTEGER CHECK (pulse_bpm IS NULL OR pulse_bpm BETWEEN 20 AND 250),
  note              TEXT,
  client_request_id TEXT,
  created_at        INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at        INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (systolic_mmhg > diastolic_mmhg)
);
CREATE INDEX idx_bp_date ON blood_pressure_logs(date, measured_at);
CREATE UNIQUE INDEX idx_bp_creq ON blood_pressure_logs(client_request_id) WHERE client_request_id IS NOT NULL;
