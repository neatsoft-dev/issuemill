-- One dispatcher sweep per three hours and one diagnosis per failed run or PR head.
CREATE TABLE recovery_claims (
    key TEXT PRIMARY KEY,
    at TIMESTAMPTZ(3) NOT NULL
);
