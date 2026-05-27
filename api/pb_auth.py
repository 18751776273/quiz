import json
import os
import urllib.error
import urllib.request

from fastapi import Header, HTTPException


PB_BASE_URL = os.getenv("PB_BASE_URL", "https://api.mol6021023.site").rstrip("/")
PB_AUTH_COLLECTION = os.getenv("PB_AUTH_COLLECTION", "user_exam")


def require_pb_user(authorization: str | None = Header(default=None)):
    if not authorization:
        raise HTTPException(status_code=401, detail="Missing Authorization header")

    raw_token = authorization.strip()
    if raw_token.lower().startswith("bearer "):
        raw_token = raw_token.split(" ", 1)[1].strip()

    if not raw_token:
        raise HTTPException(status_code=401, detail="Empty PocketBase token")

    url = f"{PB_BASE_URL}/api/collections/{PB_AUTH_COLLECTION}/auth-refresh"
    req = urllib.request.Request(
        url=url,
        data=b"{}",
        method="POST",
        headers={
            "Authorization": raw_token,
            "Content-Type": "application/json",
        },
    )

    try:
        with urllib.request.urlopen(req, timeout=6) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="ignore")
        print(f"PocketBase token 校验失败: {detail}")
        raise HTTPException(status_code=401, detail="PocketBase token invalid or expired")
    except Exception as e:
        print(f"PocketBase auth-refresh 请求失败: {e}")
        raise HTTPException(status_code=502, detail="PocketBase auth verification failed")

    record = payload.get("record") or {}
    user_id = record.get("id")

    if not user_id:
        raise HTTPException(status_code=401, detail="PocketBase user not found")

    return {
        "user_id": user_id,
        "record": record,
        "token": raw_token,
    }