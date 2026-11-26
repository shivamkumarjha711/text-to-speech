-- Speech-to-text schema (MySQL 8.0+)
-- Sessions hold a transcript; segments are the finalized utterances that make it up;
-- revisions keep an audit trail of manual edits so every change is undoable.

CREATE TABLE IF NOT EXISTS sessions (
  id          CHAR(26)      NOT NULL,
  title       VARCHAR(200)  NOT NULL,
  language    VARCHAR(8)    NOT NULL DEFAULT 'auto',
  provider    VARCHAR(32)   NOT NULL DEFAULT 'local',
  model       VARCHAR(96)   NOT NULL DEFAULT '',
  status      ENUM('recording','completed','aborted') NOT NULL DEFAULT 'recording',
  duration_ms INT UNSIGNED  NOT NULL DEFAULT 0,
  speech_ms   INT UNSIGNED  NOT NULL DEFAULT 0,
  full_text   MEDIUMTEXT    NOT NULL,
  created_at  DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at  DATETIME(3)   NULL,
  PRIMARY KEY (id),
  KEY idx_sessions_alive_created (deleted_at, created_at),
  KEY idx_sessions_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS segments (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_id CHAR(26)        NOT NULL,
  seq        INT UNSIGNED    NOT NULL,
  text       TEXT            NOT NULL,
  start_ms   INT UNSIGNED    NOT NULL DEFAULT 0,
  end_ms     INT UNSIGNED    NOT NULL DEFAULT 0,
  is_final   TINYINT(1)      NOT NULL DEFAULT 1,
  source     VARCHAR(32)     NOT NULL DEFAULT 'local',
  created_at DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_segments_session_seq (session_id, seq),
  CONSTRAINT fk_segments_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS revisions (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  session_id  CHAR(26)        NOT NULL,
  version     INT UNSIGNED    NOT NULL,
  full_text   MEDIUMTEXT      NOT NULL,
  edit_kind   VARCHAR(24)     NOT NULL DEFAULT 'manual',
  note        VARCHAR(200)    NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_revisions_session_version (session_id, version),
  CONSTRAINT fk_revisions_session FOREIGN KEY (session_id) REFERENCES sessions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
