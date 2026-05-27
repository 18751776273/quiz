import hashlib
import json
import os
from typing import Any, Generator

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from openai import OpenAI
from pydantic import BaseModel, Field
from psycopg2.extras import Json, RealDictCursor

from db import get_db_connection
from pb_auth import require_pb_user


router = APIRouter(prefix="/api/ai-explanations", tags=["ai-explanations"])

ARK_API_KEY = os.getenv("ARK_API_KEY", "").strip()
ARK_BASE_URL = os.getenv("ARK_BASE_URL", "https://ark.cn-beijing.volces.com/api/v3").strip()
ARK_MODEL = os.getenv("ARK_MODEL", "doubao-seed-2-0-pro-260215").strip()
ARK_THINKING_TYPE = os.getenv("ARK_THINKING_TYPE", "enabled").strip() or "enabled"
ARK_CHOICE_THINKING_TYPE = os.getenv("ARK_CHOICE_THINKING_TYPE", "disabled").strip() or "disabled"
ARK_ESSAY_THINKING_TYPE = os.getenv("ARK_ESSAY_THINKING_TYPE", ARK_THINKING_TYPE).strip() or ARK_THINKING_TYPE
ARK_REASONING_EFFORT = os.getenv("ARK_REASONING_EFFORT", "low").strip() or "low"
ARK_CHOICE_REASONING_EFFORT = os.getenv("ARK_CHOICE_REASONING_EFFORT", ARK_REASONING_EFFORT).strip() or ARK_REASONING_EFFORT
ARK_ESSAY_REASONING_EFFORT = os.getenv("ARK_ESSAY_REASONING_EFFORT", ARK_REASONING_EFFORT).strip() or ARK_REASONING_EFFORT
ARK_SERVICE_TIER = os.getenv("ARK_SERVICE_TIER", "default").strip() or "default"
PROMPT_VERSION = "v5-choice-no-thinking"


def _get_positive_int_env(name: str, default: str = "") -> int | None:
    raw = str(os.getenv(name, default) or "").strip()
    if not raw:
        return None
    try:
        value = int(raw)
    except ValueError:
        return None
    return value if value > 0 else None


ARK_MAX_COMPLETION_TOKENS = _get_positive_int_env("ARK_MAX_COMPLETION_TOKENS", "2500")
ARK_ESSAY_MAX_COMPLETION_TOKENS = _get_positive_int_env("ARK_ESSAY_MAX_COMPLETION_TOKENS", "8000")


class AiExplanationRequest(BaseModel):
    questionId: str = ""
    subjectName: str = ""
    chapterName: str = ""
    questionType: str = "choice"
    questionText: str
    options: dict[str, str] = Field(default_factory=dict)
    referenceAnswer: str = ""


class AiExplanationResponse(BaseModel):
    reference_answer_check: dict[str, Any] = Field(default_factory=dict)
    summary: str = ""
    options: list[dict[str, Any]] = Field(default_factory=list)


def _normalize_text(value: Any) -> str:
    return str(value or "").strip()


def _normalize_options(options: dict[str, Any]) -> dict[str, str]:
    result: dict[str, str] = {}
    for key, value in sorted((options or {}).items(), key=lambda item: str(item[0])):
        k = str(key or "").strip().upper()
        v = str(value or "").strip()
        if not k or not v:
            continue
        result[k] = v
    return result


def _fingerprint(payload: AiExplanationRequest) -> str:
    normalized = {
        "promptVersion": PROMPT_VERSION,
        "subjectName": _normalize_text(payload.subjectName),
        "chapterName": _normalize_text(payload.chapterName),
        "questionType": _normalize_text(payload.questionType) or "choice",
        "questionText": _normalize_text(payload.questionText),
        "options": _normalize_options(payload.options),
        "referenceAnswer": _normalize_text(payload.referenceAnswer).upper(),
    }
    raw = json.dumps(normalized, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _is_essay_payload(payload: AiExplanationRequest) -> bool:
    return _normalize_text(payload.questionType).lower() == "essay" or not _normalize_options(payload.options)


def _build_messages(payload: AiExplanationRequest) -> list[dict[str, Any]]:
    options = _normalize_options(payload.options)
    joined_options = "\n".join([f"{k}. {v}" for k, v in options.items()]) or "无"
    is_essay = _is_essay_payload(payload)

    if is_essay:
        system_prompt = (
            "你是严谨的医学问答题解析助手。"
            "只生成可直接背诵的大题参考答案。"
            "不要评价是否有参考答案，不要讨论正误，不要提及选项、JSON规则或题目信息不足。"
            "不要重复题干，不要写客套话。"
            "答案要分点清晰、覆盖要点、尽量完整。"
            "最终只输出一个JSON对象。"
        )

        user_prompt = f"""请解析下面这道医学大题。
科目：{_normalize_text(payload.subjectName) or '未提供'}
章节：{_normalize_text(payload.chapterName) or '未提供'}
题干：
{_normalize_text(payload.questionText)}

输出要求：
1. 只输出JSON对象，格式为：{{"summary":"...", "options":[]}}。
2. summary里直接写参考答案正文，可使用“### 小标题”、编号和换行组织内容。
3. 不要输出reference_answer_check。
4. 不要写“无法判断正误”“未提供参考答案”“没有选项”等过程性废话。"""
    else:
        system_prompt = (
            "你是严谨的医学刷题解析助手。"
            "保持辩证精神：参考答案明显不符时指出即可，不要反复校验。"
            "直接给结论和选项理由，语言精炼，避免复述题干和重复表达。"
            "最终只输出一个JSON对象。"
        )

        user_prompt = f"""请解析下面这道医学题。
科目：{_normalize_text(payload.subjectName) or '未提供'}
章节：{_normalize_text(payload.chapterName) or '未提供'}
题干：{_normalize_text(payload.questionText)}
选项：
{joined_options}
参考答案：{_normalize_text(payload.referenceAnswer).upper() or '未提供'}

输出要求：
1. summary：一句话说明正确答案和核心依据，不超过80字。
2. reference_answer_check：只在参考答案明显错误或存疑时填写纠正理由；参考答案可信时 reason 写空字符串。
   - is_reference_answer_correct：布尔值
   - correct_answer：你判断的答案，单选写 "A"，多选写 "AC"
   - reason：可信时写 ""；明显错误或存疑时才简短说明
3. options：按选项顺序输出数组。每项包含：
   - key：选项字母
   - judgement：只能写“正确”或“错误”或“存疑”
   - reason：该选项的一句话理由，避免重复题干
4. 不要写推理过程，不要重复“参考答案基本可信/总体判断”等套话。
5. 最终只输出JSON对象。"""

    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def _build_request_kwargs(payload: AiExplanationRequest, stream: bool) -> dict[str, Any]:
    is_essay = _is_essay_payload(payload)
    thinking_type = ARK_ESSAY_THINKING_TYPE if is_essay else ARK_CHOICE_THINKING_TYPE
    reasoning_effort = ARK_ESSAY_REASONING_EFFORT if is_essay else ARK_CHOICE_REASONING_EFFORT
    extra_body: dict[str, Any] = {
        "thinking": {"type": thinking_type},
        "service_tier": ARK_SERVICE_TIER,
    }

    if thinking_type != "disabled":
        extra_body["reasoning_effort"] = reasoning_effort

    max_tokens = ARK_ESSAY_MAX_COMPLETION_TOKENS if is_essay else ARK_MAX_COMPLETION_TOKENS
    if max_tokens:
        extra_body["max_completion_tokens"] = max_tokens

    kwargs: dict[str, Any] = {
        "model": ARK_MODEL,
        "messages": _build_messages(payload),
        "stream": stream,
        "extra_body": extra_body,
    }

    if stream:
        kwargs["stream_options"] = {"include_usage": True}

    return kwargs


def _as_dict(obj: Any) -> dict[str, Any]:
    if obj is None:
        return {}
    if isinstance(obj, dict):
        return obj
    if hasattr(obj, "model_dump"):
        try:
            return obj.model_dump()
        except Exception:
            return {}
    return {}


def _safe_json_loads(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    if not raw:
        raise ValueError("empty AI response")

    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.lower().startswith("json"):
            raw = raw[4:].strip()

    start = raw.find("{")
    end = raw.rfind("}")
    if start != -1 and end != -1 and end >= start:
        raw = raw[start : end + 1]

    return json.loads(raw)


def _normalize_ai_json(data: dict[str, Any], options: dict[str, str], reference_answer: str) -> dict[str, Any]:
    ref = data.get("reference_answer_check") or {}
    summary = str(data.get("summary") or "").strip()
    raw_options = data.get("options") or []
    allowed_keys = list(options.keys())
    is_ref_correct = bool(ref.get("is_reference_answer_correct", True))
    ref_reason = str(ref.get("reason") or "").strip()
    if is_ref_correct and ref_reason in {
        "参考答案基本可信",
        "参考答案可信",
        "参考答案正确",
        "参考答案符合题意",
    }:
        ref_reason = ""

    normalized_options: list[dict[str, str]] = []
    for key in allowed_keys:
        matched = None
        for item in raw_options:
            if str((item or {}).get("key") or "").strip().upper() == key:
                matched = item or {}
                break

        normalized_options.append(
            {
                "key": key,
                "judgement": str((matched or {}).get("judgement") or "待分析").strip(),
                "reason": str((matched or {}).get("reason") or "").strip(),
            }
        )

    return {
        "reference_answer_check": {
            "is_reference_answer_correct": is_ref_correct,
            "correct_answer": str(ref.get("correct_answer") or reference_answer).strip().upper(),
            "reason": ref_reason,
        },
        "summary": summary,
        "options": normalized_options,
    }


def _normalize_essay_json(data: dict[str, Any]) -> dict[str, Any]:
    summary = str(data.get("summary") or data.get("answer") or data.get("content") or "").strip()
    return {
        "reference_answer_check": {},
        "summary": summary,
        "options": [],
    }


def _extract_completion_text(resp: Any) -> str:
    data = _as_dict(resp)
    choices = data.get("choices") or []
    if not choices:
        return ""
    message = (choices[0] or {}).get("message") or {}
    content = message.get("content") or ""
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        chunks: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("text"):
                chunks.append(str(item.get("text")))
        return "".join(chunks).strip()
    return ""


def _extract_usage(data: dict[str, Any]) -> dict[str, Any]:
    usage = data.get("usage") or {}
    if not isinstance(usage, dict):
        return {}
    return usage


def _query_existing(fingerprint: str):
    conn = get_db_connection()
    try:
        cursor = conn.cursor(cursor_factory=RealDictCursor)
        cursor.execute(
            """
            SELECT id, response_json
            FROM ai_question_explanations
            WHERE fingerprint = %s
            LIMIT 1
            """,
            (fingerprint,),
        )
        row = cursor.fetchone()
        cursor.close()
        return row
    finally:
        conn.close()


def _touch_hit_count(row_id: int):
    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    UPDATE ai_question_explanations
                    SET hit_count = COALESCE(hit_count, 0) + 1,
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (row_id,),
                )
    finally:
        conn.close()


def _save_result(
    payload: AiExplanationRequest,
    fingerprint: str,
    result: dict[str, Any],
    usage: dict[str, Any] | None = None,
):
    conn = get_db_connection()
    try:
        with conn:
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    INSERT INTO ai_question_explanations (
                        fingerprint,
                        question_id,
                        subject_name,
                        chapter_name,
                        question_text,
                        options_json,
                        reference_answer,
                        response_json,
                        usage_json,
                        model_name,
                        prompt_version,
                        hit_count,
                        created_at,
                        updated_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, NOW(), NOW())
                    ON CONFLICT (fingerprint)
                    DO UPDATE SET
                        question_id = EXCLUDED.question_id,
                        subject_name = EXCLUDED.subject_name,
                        chapter_name = EXCLUDED.chapter_name,
                        question_text = EXCLUDED.question_text,
                        options_json = EXCLUDED.options_json,
                        reference_answer = EXCLUDED.reference_answer,
                        response_json = EXCLUDED.response_json,
                        usage_json = EXCLUDED.usage_json,
                        model_name = EXCLUDED.model_name,
                        prompt_version = EXCLUDED.prompt_version,
                        hit_count = ai_question_explanations.hit_count + 1,
                        updated_at = NOW()
                    """,
                    (
                        fingerprint,
                        _normalize_text(payload.questionId),
                        _normalize_text(payload.subjectName),
                        _normalize_text(payload.chapterName),
                        _normalize_text(payload.questionText),
                        Json(_normalize_options(payload.options)),
                        _normalize_text(payload.referenceAnswer).upper(),
                        Json(result),
                        Json(usage or {}),
                        ARK_MODEL,
                        PROMPT_VERSION,
                    ),
                )
    finally:
        conn.close()


def _normalize_final_result(payload: AiExplanationRequest, output_text: str) -> dict[str, Any]:
    try:
        parsed = _safe_json_loads(output_text)
        if _is_essay_payload(payload):
            return _normalize_essay_json(parsed)
        return _normalize_ai_json(
            parsed,
            _normalize_options(payload.options),
            _normalize_text(payload.referenceAnswer).upper(),
        )
    except Exception as e:
        print(f"AI 解析结果 JSON 解析失败: {e}; raw={output_text!r}")
        if _is_essay_payload(payload):
            return {
                "reference_answer_check": {},
                "summary": output_text or "模型未返回有效内容。",
                "options": [],
            }

        return {
            "reference_answer_check": {
                "is_reference_answer_correct": True,
                "correct_answer": _normalize_text(payload.referenceAnswer).upper(),
                "reason": "模型返回格式异常，已降级保存原始文本。",
            },
            "summary": output_text or "模型未返回有效内容。",
            "options": [
                {"key": key, "judgement": "待分析", "reason": ""}
                for key in _normalize_options(payload.options).keys()
            ],
        }


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _stream_generation(payload: AiExplanationRequest, fingerprint: str) -> Generator[str, None, None]:
    cached = _query_existing(fingerprint)
    if cached:
        _touch_hit_count(int(cached["id"]))
        yield _sse("status", {"source": "cache"})
        yield _sse("done", {"source": "cache", "data": cached["response_json"]})
        return

    client = OpenAI(base_url=ARK_BASE_URL, api_key=ARK_API_KEY)
    answer_parts: list[str] = []
    usage_payload: dict[str, Any] = {}

    try:
        stream = client.chat.completions.create(**_build_request_kwargs(payload, stream=True))
        yield _sse(
            "status",
            {
                "source": "model",
                "thinking": ARK_THINKING_TYPE,
                "reasoning_effort": ARK_REASONING_EFFORT,
            },
        )

        for chunk in stream:
            data = _as_dict(chunk)
            usage = _extract_usage(data)
            if usage:
                usage_payload = usage
                yield _sse("usage", usage)

            choices = data.get("choices") or []
            if not choices:
                continue

            delta = (choices[0] or {}).get("delta") or {}
            reasoning_delta = str(delta.get("reasoning_content") or "")
            if reasoning_delta:
                yield _sse("reasoning", {"delta": reasoning_delta})

            content_delta = delta.get("content") or ""
            content_text = ""
            if isinstance(content_delta, str):
                content_text = content_delta
            elif isinstance(content_delta, list):
                parts = []
                for item in content_delta:
                    if isinstance(item, dict) and item.get("text"):
                        parts.append(str(item.get("text")))
                content_text = "".join(parts)

            if content_text:
                answer_parts.append(content_text)
                yield _sse("content", {"delta": content_text})

        final_text = "".join(answer_parts).strip()
        normalized = _normalize_final_result(payload, final_text)
        _save_result(payload, fingerprint, normalized, usage_payload)
        yield _sse("done", {"source": "model", "data": normalized, "usage": usage_payload})
    except Exception as e:
        print(f"AI 流式解析调用失败: {e}")
        yield _sse("error", {"message": f"AI解析生成失败：{e}"})


@router.post("/stream")
def stream_ai_explanation(payload: AiExplanationRequest, pb_user=Depends(require_pb_user)):
    if not _normalize_text(payload.questionText):
        raise HTTPException(status_code=400, detail="questionText is required")
    if not ARK_API_KEY:
        raise HTTPException(status_code=500, detail="ARK_API_KEY is not configured")

    fingerprint = _fingerprint(payload)
    return StreamingResponse(
        _stream_generation(payload, fingerprint),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/generate")
def generate_ai_explanation(payload: AiExplanationRequest, pb_user=Depends(require_pb_user)):
    if not _normalize_text(payload.questionText):
        raise HTTPException(status_code=400, detail="questionText is required")

    fingerprint = _fingerprint(payload)
    cached = _query_existing(fingerprint)
    if cached:
        _touch_hit_count(int(cached["id"]))
        return {"code": 200, "data": cached["response_json"], "source": "cache"}

    if not ARK_API_KEY:
        raise HTTPException(status_code=500, detail="ARK_API_KEY is not configured")

    client = OpenAI(base_url=ARK_BASE_URL, api_key=ARK_API_KEY)
    try:
        resp = client.chat.completions.create(**_build_request_kwargs(payload, stream=False))
    except Exception as e:
        print(f"AI 解析调用失败: {e}")
        raise HTTPException(status_code=502, detail="AI generation failed")

    output_text = _extract_completion_text(resp)
    normalized = _normalize_final_result(payload, output_text)
    usage = _extract_usage(_as_dict(resp))
    _save_result(payload, fingerprint, normalized, usage)
    return {"code": 200, "data": normalized, "source": "model", "usage": usage}
