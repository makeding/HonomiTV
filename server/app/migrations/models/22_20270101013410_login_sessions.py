from tortoise import BaseDBAsyncClient


RUN_IN_TRANSACTION = True


async def upgrade(db: BaseDBAsyncClient) -> str:
    return """
        CREATE TABLE IF NOT EXISTS "login_sessions" (
            "id" INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
            "user_id" INT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
            "token_hash" VARCHAR(64) NOT NULL UNIQUE,
            "device_name" TEXT NOT NULL,
            "login_method" VARCHAR(16) NOT NULL,
            "ip_address" TEXT,
            "honolink_capable" INT NOT NULL DEFAULT 0,
            "honolink_binding" TEXT,
            "revoked" INT NOT NULL DEFAULT 0,
            "last_seen_at" TIMESTAMP NOT NULL,
            "expires_at" TIMESTAMP NOT NULL,
            "created_at" TIMESTAMP NOT NULL
        );
        ALTER TABLE "device_auth" ADD "ip_address" TEXT;
    """


async def downgrade(db: BaseDBAsyncClient) -> str:
    return """
        ALTER TABLE "device_auth" DROP COLUMN "ip_address";
        DROP TABLE IF EXISTS "login_sessions";
    """


MODELS_STATE = (
    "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"
    "g4GpofzL7/H7ErCSU="
)
