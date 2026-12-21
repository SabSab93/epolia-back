CREATE TABLE "password_recoveries" (
  "user_id" UUID PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "token_hash" TEXT UNIQUE,
  "expires_at" TIMESTAMPTZ(3),
  "session_version" INTEGER,
  "pending_at" TIMESTAMPTZ(3),
  "sent_at" TIMESTAMPTZ(3)[] NOT NULL DEFAULT ARRAY[]::TIMESTAMPTZ(3)[]
);
