import json
import os
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from psycopg2.extras import Json, RealDictCursor, execute_batch

from db import get_db_connection
from pb_auth import require_pb_user


router = APIRouter(prefix="/api/library", tags=["library"])


class LibraryItem(BaseModel):
    subscribeId: str
    bankName: str = ""
    sourceKey: str = "unknown"
    sourceLabel: str = "未知来源"
    order: int = 0


class LibrarySnapshotRequest(BaseModel):
    items: list[LibraryItem] = Field(default_factory=list)


class LibrarySummaryItem(BaseModel):
    subscribeId: str
    totalQuestions: int = 0
    chapterCount: int = 0
    doneCount: int = 0
    clientTimestamp: int = 0


class LibrarySummaryBatchRequest(BaseModel):
    items: list[LibrarySummaryItem] = Field(default_factory=list)


class LibraryQuizStateItem(BaseModel):
    subscribeId: str
    quizState: dict = Field(default_factory=dict)
    clientTimestamp: int = 0


class LibraryQuizStateBatchRequest(BaseModel):
    items: list[LibraryQuizStateItem] = Field(default_factory=list)


class RootQuestionSourceUpdateRequest(BaseModel):
    bankDir: str = ""
    sourceFile: str = ""
    questionId: str
    questionType: str = ""
    text: str = ""
    answer: str = ""
    originalText: str = ""
    originalAnswer: str = ""


TIKU_DATA_ROOT = Path(os.getenv("TIKU_DATA_ROOT", "/opt/docker/clinical_project/tiku_data")).resolve()


def _serialize_library_row(row):
    return {
        "subscribeId": row["subscribe_id"],
        "bankName": row["bank_name"] or "",
        "sourceKey": row["source_key"] or "unknown",
        "sourceLabel": row["source_label"] or "未知来源",
        "order": int(row["order_index"] or 0),
        "totalQuestions": int(row.get("total_questions") or 0),
        "chapterCount": int(row.get("chapter_count") or 0),
        "doneCount": int(row.get("done_count") or 0),
        "summaryClientTimestamp": int(row.get("summary_client_timestamp") or 0),
        "summaryUpdatedAt": row["summary_updated_at"].isoformat() if row.get("summary_updated_at") else None,
        "quizState": row.get("quiz_state") or {},
        "quizStateClientTimestamp": int(row.get("quiz_state_client_timestamp") or 0),
        "quizStateUpdatedAt": row["quiz_state_updated_at"].isoformat() if row.get("quiz_state_updated_at") else None,
    }


def _ensure_root_user(pb_user):
    record = pb_user.get("record") or {}
    if record.get("role") != "root":
        raise HTTPException(status_code=403, detail="Root permission required")


def _safe_bank_root(bank_dir: str) -> Path:
    clean = (bank_dir or "").strip().strip("/\\")
    if not clean:
        raise HTTPException(status_code=400, detail="Missing bankDir")

    target = (TIKU_DATA_ROOT / clean).resolve()
    if target != TIKU_DATA_ROOT and TIKU_DATA_ROOT not in target.parents:
        raise HTTPException(status_code=400, detail="Invalid bankDir")
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=404, detail="Bank directory not found")
    return target


def _candidate_json_files(bank_root: Path, source_file: str) -> list[Path]:
    clean = (source_file or "").strip().strip("/\\")
    if clean:
        candidate = (bank_root / clean).resolve()
        if bank_root == candidate or bank_root not in candidate.parents:
            raise HTTPException(status_code=400, detail="Invalid sourceFile")
        if candidate.exists() and candidate.suffix.lower() == ".json":
            return [candidate]
    return sorted(p for p in bank_root.rglob("*.json") if p.name != "index.json")


def _node_text(value: dict) -> str:
    for key in ("content", "questionTitle", "title", "text", "s"):
        if key in value:
            return str(value.get(key) or "")
    return ""


def _find_question_node(value, question_id: str, original_text: str = ""):
    if isinstance(value, dict):
        if str(value.get("id") or "") == question_id:
            return value
        if original_text and _node_text(value).strip() == original_text.strip():
            return value
        nested = value.get("data")
        if isinstance(nested, dict) and str(nested.get("id") or "") == question_id:
            return nested
        if isinstance(nested, dict) and original_text and _node_text(nested).strip() == original_text.strip():
            return nested
        for child in value.values():
            found = _find_question_node(child, question_id, original_text)
            if found is not None:
                return found
    elif isinstance(value, list):
        for child in value:
            found = _find_question_node(child, question_id, original_text)
            if found is not None:
                return found
    return None


def _update_question_node(node: dict, payload: RootQuestionSourceUpdateRequest):
    for key in ("content", "questionTitle", "title", "text", "s"):
        if key in node:
            node[key] = payload.text
            break
    else:
        node["content" if payload.questionType == "essay" else "title"] = payload.text

    for key in ("answer", "a", "reference_answer", "referenceAnswer", "obAnswer", "correct_answer"):
        if key in node:
            node[key] = payload.answer
            break
    else:
        node["answer"] = payload.answer


@router.get("/snapshot")
def get_library_snapshot(pb_user=Depends(require_pb_user)):
    user_id = pb_user["user_id"]

    conn = get_db_connection()
    try:
        cursor = conn.cursor(cursor_factory=RealDictCursor)
        cursor.execute(
            """
            SELECT
                subscribe_id,
                bank_name,
                source_key,
                source_label,
                order_index,
                total_questions,
                chapter_count,
                done_count,
                summary_client_timestamp,
                summary_updated_at,
                quiz_state,
                quiz_state_client_timestamp,
                quiz_state_updated_at
            FROM user_question_bank_state
            WHERE pb_user_id = %s
            ORDER BY order_index ASC, updated_at DESC
            """,
            (user_id,),
        )
        rows = cursor.fetchall()
        cursor.close()

        return {
            "code": 200,
            "data": [_serialize_library_row(row) for row in rows],
        }
    finally:
        conn.close()


@router.put("/snapshot")
def replace_library_snapshot(payload: LibrarySnapshotRequest, pb_user=Depends(require_pb_user)):
    user_id = pb_user["user_id"]
    items = payload.items or []

    if len(items) > 500:
        raise HTTPException(status_code=413, detail="Too many subscribed banks in one request")

    normalized = []
    seen = set()

    for index, item in enumerate(sorted(items, key=lambda x: int(x.order or 0))):
        subscribe_id = (item.subscribeId or "").strip()
        if not subscribe_id or subscribe_id in seen:
            continue

        seen.add(subscribe_id)
        normalized.append(
            (
                user_id,
                subscribe_id,
                (item.bankName or "").strip(),
                (item.sourceKey or "unknown").strip() or "unknown",
                (item.sourceLabel or "未知来源").strip() or "未知来源",
                index,
            )
        )

    keep_ids = [row[1] for row in normalized]

    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                if keep_ids:
                    cursor.execute(
                        """
                        DELETE FROM user_question_bank_state
                        WHERE pb_user_id = %s
                          AND subscribe_id <> ALL(%s)
                        """,
                        (user_id, keep_ids),
                    )
                else:
                    cursor.execute(
                        """
                        DELETE FROM user_question_bank_state
                        WHERE pb_user_id = %s
                        """,
                        (user_id,),
                    )

                if normalized:
                    execute_batch(
                        cursor,
                        """
                        INSERT INTO user_question_bank_state (
                            pb_user_id,
                            subscribe_id,
                            bank_name,
                            source_key,
                            source_label,
                            order_index,
                            updated_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, NOW())
                        ON CONFLICT (pb_user_id, subscribe_id)
                        DO UPDATE SET
                            bank_name = EXCLUDED.bank_name,
                            source_key = EXCLUDED.source_key,
                            source_label = EXCLUDED.source_label,
                            order_index = EXCLUDED.order_index,
                            updated_at = NOW()
                        """,
                        normalized,
                        page_size=200,
                    )

        return {
            "code": 200,
            "data": {
                "count": len(normalized),
            },
        }
    finally:
        conn.close()


@router.post("/summary/batch")
def batch_update_library_summary(payload: LibrarySummaryBatchRequest, pb_user=Depends(require_pb_user)):
    user_id = pb_user["user_id"]
    items = payload.items or []

    if len(items) > 500:
        raise HTTPException(status_code=413, detail="Too many library summaries in one request")

    normalized = []
    seen = set()

    for item in items:
        subscribe_id = (item.subscribeId or "").strip()
        if not subscribe_id or subscribe_id in seen:
            continue

        seen.add(subscribe_id)
        ts = max(int(item.clientTimestamp or 0), 0)
        normalized.append(
            (
                max(int(item.totalQuestions or 0), 0),
                max(int(item.chapterCount or 0), 0),
                max(int(item.doneCount or 0), 0),
                ts,
                user_id,
                subscribe_id,
                ts,
            )
        )

    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                if normalized:
                    execute_batch(
                        cursor,
                        """
                        UPDATE user_question_bank_state
                        SET
                            total_questions = %s,
                            chapter_count = %s,
                            done_count = %s,
                            summary_client_timestamp = %s,
                            summary_updated_at = NOW()
                        WHERE pb_user_id = %s
                          AND subscribe_id = %s
                          AND COALESCE(summary_client_timestamp, 0) <= %s
                        """,
                        normalized,
                        page_size=200,
                    )

        return {
            "code": 200,
            "data": {
                "count": len(normalized),
            },
        }
    finally:
        conn.close()


@router.post("/quiz-state/batch")
def batch_update_library_quiz_state(payload: LibraryQuizStateBatchRequest, pb_user=Depends(require_pb_user)):
    user_id = pb_user["user_id"]
    items = payload.items or []

    if len(items) > 500:
        raise HTTPException(status_code=413, detail="Too many quiz states in one request")

    normalized = []
    seen = set()

    for item in items:
        subscribe_id = (item.subscribeId or "").strip()
        if not subscribe_id or subscribe_id in seen:
            continue

        seen.add(subscribe_id)
        ts = max(int(item.clientTimestamp or 0), 0)
        normalized.append(
            (
                Json(item.quizState or {}),
                ts,
                user_id,
                subscribe_id,
                ts,
            )
        )

    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                if normalized:
                    execute_batch(
                        cursor,
                        """
                        UPDATE user_question_bank_state
                        SET
                            quiz_state = %s,
                            quiz_state_client_timestamp = %s,
                            quiz_state_updated_at = NOW()
                        WHERE pb_user_id = %s
                          AND subscribe_id = %s
                          AND COALESCE(quiz_state_client_timestamp, 0) <= %s
                        """,
                        normalized,
                        page_size=200,
                    )

        return {
            "code": 200,
            "data": {
                "count": len(normalized),
            },
        }
    finally:
        conn.close()


@router.put("/root/question-source")
def update_root_question_source(
    payload: RootQuestionSourceUpdateRequest,
    pb_user=Depends(require_pb_user),
):
    _ensure_root_user(pb_user)

    question_id = (payload.questionId or "").strip()
    if not question_id:
        raise HTTPException(status_code=400, detail="Missing questionId")

    bank_root = _safe_bank_root(payload.bankDir)
    files = _candidate_json_files(bank_root, payload.sourceFile)

    for path in files:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            continue

        node = _find_question_node(data, question_id, payload.originalText)
        if node is None:
            continue

        _update_question_node(node, payload)
        path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

        return {
            "code": 200,
            "data": {
                "sourceFile": str(path.relative_to(bank_root)).replace("\\", "/"),
            },
        }

    raise HTTPException(status_code=404, detail="Question not found in source JSON")
