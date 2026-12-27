CREATE TABLE IF NOT EXISTS experiments (
    id uuid PRIMARY KEY,
    request_key text NOT NULL UNIQUE,
    submitted text NOT NULL,
    definition jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS trials (
    id uuid PRIMARY KEY,
    experiment uuid NOT NULL REFERENCES experiments,
    position integer NOT NULL,
    spec jsonb NOT NULL,
    state text NOT NULL DEFAULT 'pending'
        CHECK (state IN ('pending','running','completed','failed','cancelled')),
    attempt integer NOT NULL DEFAULT 0,
    owner text,
    deadline timestamptz,
    available timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE(experiment, position)
);
CREATE INDEX IF NOT EXISTS ready_trials ON trials(available)
    WHERE state IN ('pending','running');
CREATE TABLE IF NOT EXISTS attempts (
    trial uuid NOT NULL REFERENCES trials,
    number integer NOT NULL,
    worker text NOT NULL,
    started timestamptz NOT NULL DEFAULT clock_timestamp(),
    ended timestamptz,
    outcome text,
    PRIMARY KEY (trial, number)
);
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
CREATE TABLE IF NOT EXISTS results (
    trial uuid PRIMARY KEY REFERENCES trials,
    receipt uuid NOT NULL UNIQUE,
    digest text NOT NULL,
    evidence jsonb NOT NULL,
    metrics jsonb NOT NULL,
    accepted timestamptz NOT NULL DEFAULT clock_timestamp()
);
