from fastapi import APIRouter
import psycopg2.extras

from db import get_db_connection


router = APIRouter(prefix="/api/comments", tags=["comments"])


@router.get("/{question_id}")
def get_comments(question_id: str):
    conn = get_db_connection()
    try:
        cursor = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cursor.execute(
            """
            SELECT *
            FROM question_comments
            WHERE question_id = %s
            ORDER BY praise_num DESC
            """,
            (question_id,),
        )
        comments = cursor.fetchall()
        cursor.close()
        return {"code": 200, "data": comments}
    finally:
        conn.close()