from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from psycopg2.extras import RealDictCursor, execute_batch

from db import get_db_connection
from pb_auth import require_pb_user


router = APIRouter(prefix="/api/progress", tags=["progress"])


class ProgressChange(BaseModel):
    id: str
    op: Literal["upsert", "delete"]
    selected: str | None = None
    isCorrect: bool | None = None
    starred: bool = False
    timestamp: int = 0


class ProgressBatchRequest(BaseModel):
    changes: list[ProgressChange] = Field(default_factory=list)


def _serialize_progress_row(row):
    return {
        "id": row["question_id"],
        "selected": row["selected"],
        "isCorrect": bool(row["is_correct"]),
        "starred": bool(row["starred"]),
        "timestamp": int(row["client_timestamp"] or 0),
    }


@router.get("/all")
def get_all_progress(pb_user=Depends(require_pb_user)):
    user_id = pb_user["user_id"]

    conn = get_db_connection()
    try:
        cursor = conn.cursor(cursor_factory=RealDictCursor)
        cursor.execute(
            """
            SELECT question_id, selected, is_correct, starred, client_timestamp
            FROM user_question_progress
            WHERE pb_user_id = %s
            ORDER BY updated_at DESC
            """,
            (user_id,),
        )
        rows = cursor.fetchall()
        cursor.close()

        return {
            "code": 200,
            "data": [_serialize_progress_row(row) for row in rows],
        }
    finally:
        conn.close()


@router.post("/batch")
def batch_sync_progress(payload: ProgressBatchRequest, pb_user=Depends(require_pb_user)):
    user_id = pb_user["user_id"]
    changes = payload.changes or []

    if len(changes) > 2000:
        raise HTTPException(status_code=413, detail="Too many progress changes in one request")

    upserts = [item for item in changes if item.op == "upsert"]
    deletes = [item.id for item in changes if item.op == "delete"]

    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                if upserts:
                    execute_batch(
                        cursor,
                        """
                        INSERT INTO user_question_progress (
                            pb_user_id,
                            question_id,
                            selected,
                            is_correct,
                            starred,
                            client_timestamp,
                            updated_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, NOW())
                        ON CONFLICT (pb_user_id, question_id)
                        DO UPDATE SET
                            selected = EXCLUDED.selected,
                            is_correct = EXCLUDED.is_correct,
                            starred = EXCLUDED.starred,
                            client_timestamp = EXCLUDED.client_timestamp,
                            updated_at = NOW()
                        """,
                        [
                            (
                                user_id,
                                item.id,
                                item.selected,
                                bool(item.isCorrect),
                                bool(item.starred),
                                int(item.timestamp or 0),
                            )
                            for item in upserts
                        ],
                        page_size=200,
                    )

                if deletes:
                    cursor.execute(
                        """
                        DELETE FROM user_question_progress
                        WHERE pb_user_id = %s
                          AND question_id = ANY(%s)
                        """,
                        (user_id, deletes),
                    )

        return {
            "code": 200,
            "data": {
                "upserted": len(upserts),
                "deleted": len(deletes),
            },
        }
    finally:
        conn.close()