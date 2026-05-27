import json
import os
import sqlite3
import urllib.error
import urllib.request

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from db import get_db_connection
from pb_auth import require_pb_user


router = APIRouter(prefix="/api/auth", tags=["auth"])

PB_BASE_URL = os.getenv("PB_BASE_URL", "https://api.mol6021023.site").rstrip("/")
PB_AUTH_COLLECTION = os.getenv("PB_AUTH_COLLECTION", "user_exam")
PB_DATA_DB = os.getenv("PB_DATA_DB", "/opt/docker/clinical_project/pb_data/data.db")


class PasswordOtpRequest(BaseModel):
    identity: str


class DestroyAccountRequest(BaseModel):
    password: str


def _is_email(value: str) -> bool:
    return "@" in value and "." in value.rsplit("@", 1)[-1]


def _resolve_email(identity: str) -> str:
    value = identity.strip()
    if not value:
        raise HTTPException(status_code=400, detail="请输入用户名、手机或邮箱")

    if _is_email(value):
        return value

    if not os.path.exists(PB_DATA_DB):
        raise HTTPException(status_code=500, detail="PocketBase 数据库不可用")

    with sqlite3.connect(PB_DATA_DB) as con:
        con.row_factory = sqlite3.Row
        row = con.execute(
            """
            select email
            from user_exam
            where username = ? or phone = ?
            limit 1
            """,
            (value, value),
        ).fetchone()

    email = (row["email"] if row else "").strip()
    if not email:
        raise HTTPException(status_code=404, detail="未找到对应账户或账户邮箱为空")
    return email


@router.post("/request-password-otp")
def request_password_otp(payload: PasswordOtpRequest):
    email = _resolve_email(payload.identity)
    url = f"{PB_BASE_URL}/api/collections/{PB_AUTH_COLLECTION}/request-otp"
    req = urllib.request.Request(
        url=url,
        data=json.dumps({"email": email}).encode("utf-8"),
        method="POST",
        headers={"Content-Type": "application/json"},
    )

    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="ignore")
        print(f"PocketBase OTP 发送失败: {detail}")
        raise HTTPException(status_code=400, detail="验证码发送失败，请确认账户邮箱是否正确")
    except Exception as e:
        print(f"PocketBase OTP 请求失败: {e}")
        raise HTTPException(status_code=502, detail="验证码服务暂时不可用")


def _pb_json_request(method: str, path: str, payload: dict | None = None, token: str | None = None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = token
    req = urllib.request.Request(
        url=f"{PB_BASE_URL}{path}",
        data=data,
        method=method,
        headers=headers,
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else None


def _verify_password(record: dict, password: str) -> None:
    identity = (
        (record.get("username") or "").strip()
        or (record.get("phone") or "").strip()
        or (record.get("email") or "").strip()
    )
    if not identity or not password:
        raise HTTPException(status_code=400, detail="请输入账户密码")

    try:
        auth = _pb_json_request(
            "POST",
            f"/api/collections/{PB_AUTH_COLLECTION}/auth-with-password",
            {"identity": identity, "password": password},
        )
    except urllib.error.HTTPError:
        raise HTTPException(status_code=401, detail="账户密码不正确")
    except Exception as e:
        print(f"PocketBase 密码校验失败: {e}")
        raise HTTPException(status_code=502, detail="账户验证暂时不可用")

    if (auth.get("record") or {}).get("id") != record.get("id"):
        raise HTTPException(status_code=401, detail="账户密码不正确")


def _delete_pb_record(record_id: str, token: str) -> None:
    try:
        _pb_json_request(
            "DELETE",
            f"/api/collections/{PB_AUTH_COLLECTION}/records/{record_id}",
            token=token,
        )
        return
    except urllib.error.HTTPError as e:
        print(f"PocketBase API 删除账户失败，尝试 SQLite 删除: {e.code}")
    except Exception as e:
        print(f"PocketBase API 删除账户请求失败，尝试 SQLite 删除: {e}")

    with sqlite3.connect(PB_DATA_DB) as con:
        con.execute(f"delete from {PB_AUTH_COLLECTION} where id = ?", (record_id,))


@router.post("/destroy-account")
def destroy_account(payload: DestroyAccountRequest, pb_user=Depends(require_pb_user)):
    record = pb_user.get("record") or {}
    user_id = pb_user["user_id"]
    token = pb_user["token"]

    _verify_password(record, payload.password)

    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                cursor.execute("delete from user_question_progress where pb_user_id = %s", (user_id,))
                cursor.execute("delete from user_question_bank_state where pb_user_id = %s", (user_id,))
    finally:
        conn.close()

    _delete_pb_record(user_id, token)

    return {"code": 200, "data": {"deleted": True}}
