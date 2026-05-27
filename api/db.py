import os

import psycopg2
from fastapi import HTTPException


DB_HOST = os.getenv("DB_HOST", "127.0.0.1")
DB_PORT = os.getenv("DB_PORT", "5432")
DB_NAME = os.getenv("DB_NAME", "clinical_data")
DB_USER = os.getenv("DB_USER", "admin")
DB_PASS = os.getenv("DB_PASS", "")


def get_db_connection():
    if not DB_PASS:
        raise HTTPException(status_code=500, detail="DB_PASS is not configured")

    try:
        return psycopg2.connect(
            host=DB_HOST,
            port=DB_PORT,
            dbname=DB_NAME,
            user=DB_USER,
            password=DB_PASS,
        )
    except Exception as e:
        print(f"数据库连接失败: {e}")
        raise HTTPException(status_code=500, detail="Database connection failed")


def ensure_progress_table():
    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS user_question_progress (
                        pb_user_id TEXT NOT NULL,
                        question_id TEXT NOT NULL,
                        selected TEXT,
                        is_correct BOOLEAN NOT NULL DEFAULT FALSE,
                        starred BOOLEAN NOT NULL DEFAULT FALSE,
                        client_timestamp BIGINT NOT NULL DEFAULT 0,
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        PRIMARY KEY (pb_user_id, question_id)
                    );
                    """
                )

                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_user_question_progress_user_updated
                    ON user_question_progress (pb_user_id, updated_at DESC);
                    """
                )
    finally:
        conn.close()


def ensure_library_table():
    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS user_question_bank_state (
                        pb_user_id TEXT NOT NULL,
                        subscribe_id TEXT NOT NULL,
                        bank_name TEXT NOT NULL DEFAULT '',
                        source_key TEXT NOT NULL DEFAULT 'unknown',
                        source_label TEXT NOT NULL DEFAULT '未知来源',
                        order_index INTEGER NOT NULL DEFAULT 0,
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        PRIMARY KEY (pb_user_id, subscribe_id)
                    );
                    """
                )

                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS total_questions INTEGER NOT NULL DEFAULT 0;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS chapter_count INTEGER NOT NULL DEFAULT 0;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS done_count INTEGER NOT NULL DEFAULT 0;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS summary_client_timestamp BIGINT NOT NULL DEFAULT 0;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS summary_updated_at TIMESTAMPTZ;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS quiz_state JSONB NOT NULL DEFAULT '{}'::jsonb;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS quiz_state_client_timestamp BIGINT NOT NULL DEFAULT 0;
                    """
                )
                cursor.execute(
                    """
                    ALTER TABLE user_question_bank_state
                    ADD COLUMN IF NOT EXISTS quiz_state_updated_at TIMESTAMPTZ;
                    """
                )

                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_user_question_bank_state_user_order
                    ON user_question_bank_state (pb_user_id, order_index ASC, updated_at DESC);
                    """
                )
    finally:
        conn.close()


def ensure_ai_explanations_table():
    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    CREATE TABLE IF NOT EXISTS ai_question_explanations (
                        id BIGSERIAL PRIMARY KEY,
                        fingerprint TEXT NOT NULL UNIQUE,
                        question_id TEXT NOT NULL DEFAULT '',
                        subject_name TEXT NOT NULL DEFAULT '',
                        chapter_name TEXT NOT NULL DEFAULT '',
                        question_text TEXT NOT NULL DEFAULT '',
                        options_json JSONB NOT NULL DEFAULT '{}'::jsonb,
                        reference_answer TEXT NOT NULL DEFAULT '',
                        response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
                        usage_json JSONB NOT NULL DEFAULT '{}'::jsonb,
                        model_name TEXT NOT NULL DEFAULT '',
                        prompt_version TEXT NOT NULL DEFAULT 'v1',
                        hit_count INTEGER NOT NULL DEFAULT 0,
                        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                    );
                    """
                )

                cursor.execute(
                    """
                    ALTER TABLE ai_question_explanations
                    ADD COLUMN IF NOT EXISTS usage_json JSONB NOT NULL DEFAULT '{}'::jsonb;
                    """
                )

                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_ai_question_explanations_question_id
                    ON ai_question_explanations (question_id);
                    """
                )
                cursor.execute(
                    """
                    CREATE INDEX IF NOT EXISTS idx_ai_question_explanations_updated_at
                    ON ai_question_explanations (updated_at DESC);
                    """
                )
    finally:
        conn.close()
