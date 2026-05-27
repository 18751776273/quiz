import json
import re
import sys
from pathlib import Path


CN_NUM = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
    "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
    "十一": 11, "十二": 12, "十三": 13, "十四": 14,
}


def clean_line(line):
    line = re.sub(r"^#+\s*", "", line.strip())
    return re.sub(r"\s+", " ", line).strip()


def compact(lines):
    return "\n".join(clean_line(line) for line in lines if clean_line(line)).strip()


def structured_compact(lines):
    result = []
    for line in trim_tail_noise_lines(lines):
        text = clean_line(line)
        if text:
            result.append(text)
    return "\n".join(result).strip()


def find_next_heading(lines, start):
    for index in range(start, len(lines)):
        if lines[index].lstrip().startswith("#"):
            text = clean_line(lines[index])
            if text:
                return index, text
    return None, ""


def find_heading(lines, start, end, pattern):
    for index in range(start, end):
        if lines[index].lstrip().startswith("#") and re.search(pattern, clean_line(lines[index])):
            return index
    return -1


def find_line(lines, start, end, pattern):
    for index in range(start, end):
        if re.search(pattern, clean_line(lines[index])):
            return index
    return -1


def find_next_heading_index(lines, start, end, exclude_patterns=()):
    for index in range(start, end):
        if not lines[index].lstrip().startswith("#"):
            continue
        text = clean_line(lines[index])
        if any(re.search(pattern, text) for pattern in exclude_patterns):
            continue
        return index
    return -1


def option_segments(line):
    matches = list(re.finditer(r"(?<!\S)([A-Z])\.\s*", line))
    segments = []
    for index, match in enumerate(matches):
        key = match.group(1)
        value_start = match.end()
        value_end = matches[index + 1].start() if index + 1 < len(matches) else len(line)
        value = line[value_start:value_end].strip()
        if value:
            segments.append((key, value))
    return segments


def normalize_answer(value):
    letters = re.findall(r"[A-Z]", str(value or "").upper())
    return ",".join(dict.fromkeys(letters))


def parse_numbered_items(text):
    normalized = "\n".join(clean_line(line) for line in text.splitlines() if clean_line(line))
    normalized = re.sub(r"\s+", " ", normalized).strip()
    matches = list(re.finditer(r"(?<![A-Za-z0-9])(\d+)\.\s+", normalized))
    items = []
    for index, match in enumerate(matches):
        number = int(match.group(1))
        start = match.end()
        end = matches[index + 1].start() if index + 1 < len(matches) else len(normalized)
        value = normalized[start:end].strip()
        if value:
            items.append((number, value))
    return sorted(items, key=lambda item: item[0])


def format_numbered_items(items):
    return "\n".join(f"{number}. {value}" for number, value in items).strip()


def trim_tail_noise_lines(lines):
    result = list(lines)
    while result:
        tail = clean_line(result[-1])
        if not tail:
            result.pop()
            continue
        if re.fullmatch(r"[\u4e00-\u9fff（）()·\s]{2,80}", tail) and not re.search(
            r"[，。；：、！？:;,.!?①②③④⑤⑥⑦⑧⑨⑩]", tail
        ):
            result.pop()
            continue
        break
    return result


def section_kind(title):
    text = clean_line(title)
    if "名词解释" in text:
        return "名词解释"
    if "填空" in text:
        return "填空题"
    if "简答题" in text or text == "简答":
        return "简答题"
    if "病例分析" in text:
        return "病例分析题"
    if "选择题" in text:
        return "选择题"
    return ""


def collect_sections(lines, start, end):
    starts = []
    for index in range(start, end):
        if not lines[index].lstrip().startswith("#"):
            continue
        kind = section_kind(lines[index])
        if kind:
            starts.append((index, kind, clean_line(lines[index])))

    sections = []
    for idx, (section_start, kind, title) in enumerate(starts):
        section_end = starts[idx + 1][0] if idx + 1 < len(starts) else end
        sections.append({
            "start": section_start,
            "end": section_end,
            "kind": kind,
            "title": title,
            "body": lines[section_start + 1:section_end],
        })
    return sections


def normalize_section_body(lines, preserve_structure=False):
    if preserve_structure:
        return structured_compact(lines)
    text = "\n".join(trim_tail_noise_lines(lines))
    items = parse_numbered_items(text)
    if items:
        return format_numbered_items(items)
    return compact(trim_tail_noise_lines(lines))


def parse_choice_questions(lines):
    questions = []
    current = None
    last_option = None
    q_type = ""
    group_stem = ""
    group_options = {}

    def finish():
        nonlocal current, last_option
        if current:
            current["text"] = re.sub(r"\n{3,}", "\n\n", current["text"]).strip()
            questions.append(current)
        current = None
        last_option = None

    for raw in lines:
        line = clean_line(raw)
        if not line:
            continue
        type_match = re.search(r"【([^】]+)】", line)
        if type_match:
            finish()
            q_type = type_match.group(1).strip()
            group_stem = ""
            group_options = {}
            continue
        group_match = re.match(r"^\(?\s*(\d+)\s*[~～\-—]\s*(\d+)\s*题共用备选答案\s*\)?$", line)
        if group_match:
            finish()
            group_stem = line
            group_options = {}
            continue
        q_match = re.match(r"^(\d+)\.\s*(.+)$", line)
        if q_match:
            finish()
            text = q_match.group(2).strip()
            if group_stem:
                text = f"{group_stem}\n{text}"
            current = {
                "number": int(q_match.group(1)),
                "text": text,
                "options": dict(group_options),
                "question_type": q_type,
            }
            last_option = None
            continue
        opts = option_segments(line)
        if opts:
            for key, value in opts:
                if current is None and group_stem:
                    group_options[key] = value
                elif current is not None:
                    current["options"][key] = value
                    last_option = key
            continue
        if current is not None:
            if last_option:
                current["options"][last_option] = f"{current['options'][last_option]} {line}".strip()
            else:
                current["text"] = f"{current['text']}\n{line}".strip()
        elif group_stem:
            group_stem = f"{group_stem}\n{line}".strip()
    finish()
    return questions


def parse_choice_answers(lines):
    answer_map = {}
    q_type = ""
    current_keys = []

    def append_analysis(text):
        if not current_keys or not text:
            return
        for key in current_keys:
            answer_map[key]["explain"] = f"{answer_map[key].get('explain', '')} {text}".strip()

    for raw in lines:
        line = clean_line(raw)
        if not line:
            continue
        type_match = re.search(r"【([^】]+)】", line)
        if type_match:
            q_type = type_match.group(1).strip()
            current_keys = []
            continue
        if not re.match(r"^\d+\.\s*", line):
            append_analysis(line)
            continue

        if re.search(r"试题分析\s*[:：]", line):
            before, after = re.split(r"试题分析\s*[:：]", line, maxsplit=1)
        else:
            before, after = line, ""
        pairs = re.findall(r"(\d+)\.\s*([A-Z]+)", before.upper())
        current_keys = []
        for number, answer in pairs:
            key = (q_type, int(number))
            answer_map[key] = {"answer": normalize_answer(answer), "explain": ""}
            current_keys.append(key)
        append_analysis(after)
    return answer_map


def chapter_number(title):
    match = re.search(r"第([一二三四五六七八九十]+)章", title)
    return CN_NUM.get(match.group(1), 0) if match else 0


def build():
    source = Path(sys.argv[1])
    output_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else Path.cwd()
    lines = source.read_text(encoding="utf-8").splitlines()

    chapter_starts = []
    for index, raw in enumerate(lines):
        text = clean_line(raw)
        if re.fullmatch(r"第[一二三四五六七八九十]+章", text):
            number = chapter_number(text)
            if 1 <= number <= 14:
                title_index, title = find_next_heading(lines, index + 1)
                chapter_starts.append((index, title_index, text, title))
            elif number == 15:
                chapter_starts.append((index, None, text, ""))
                break

    real_chapters = [item for item in chapter_starts if item[1] is not None and chapter_number(item[2]) <= 14]
    stop_index = next((item[0] for item in chapter_starts if chapter_number(item[2]) == 15), len(lines))

    catalog_children = []
    choice_questions = []
    essay_questions = []

    for idx, (chapter_start, title_index, chapter_marker, chapter_title) in enumerate(real_chapters, 1):
        next_start = real_chapters[idx][0] if idx < len(real_chapters) else stop_index
        chap_id = f"surgery_foundation_ch{idx:02d}"
        chapter_label = f"{chapter_marker} {chapter_title}"
        catalog_children.append({
            "chapter_id": chap_id,
            "parent_id": "surgery_foundation",
            "title": chapter_label,
        })

        objective_start = find_heading(lines, title_index + 1, next_start, r"^学习目标$")
        focus_start = find_heading(lines, title_index + 1, next_start, r"^重点和难点内容$")
        exercise_start = find_heading(lines, title_index + 1, next_start, r"^习题$")
        answer_start = find_heading(lines, title_index + 1, next_start, r"^参考答案$")
        if focus_start == -1 and objective_start != -1 and exercise_start != -1:
            focus_start = find_line(lines, objective_start + 1, exercise_start, r"^重点和难点内容$")
        first_content_start = -1
        if objective_start != -1 and exercise_start != -1:
            first_content_start = find_next_heading_index(
                lines,
                objective_start + 1,
                exercise_start,
                exclude_patterns=(r"^重点和难点内容$",),
            )

        essay_count = 0
        choice_count = 0

        if objective_start != -1 and exercise_start != -1:
            goal_end = focus_start if focus_start != -1 else (first_content_start if first_content_start != -1 else exercise_start)
            body = compact(lines[objective_start + 1:goal_end])
            if body:
                essay_count += 1
                essay_questions.append({
                    "id": f"{chap_id}_essay_{essay_count:03d}",
                    "chapter_id": chap_id,
                    "type": "essay",
                    "isEssay": True,
                    "content": f"{chapter_label}：学习目标\n{body}",
                    "answer": "",
                    "explanation": "",
                })

        focus_body_start = focus_start + 1 if focus_start != -1 else first_content_start
        if focus_body_start != -1 and exercise_start != -1 and focus_body_start < exercise_start:
            body = compact(lines[focus_body_start:exercise_start])
            if body:
                essay_count += 1
                essay_questions.append({
                    "id": f"{chap_id}_essay_{essay_count:03d}",
                    "chapter_id": chap_id,
                    "type": "essay",
                    "isEssay": True,
                    "content": f"{chapter_label}：重点和难点内容\n{body}",
                    "answer": "",
                    "explanation": "",
                })

        if exercise_start == -1 or answer_start == -1:
            continue

        prompt_sections = collect_sections(lines, exercise_start + 1, answer_start)
        answer_sections = collect_sections(lines, answer_start + 1, next_start)
        answer_by_kind = {
            section["kind"]: normalize_section_body(section["body"], preserve_structure=True)
            for section in answer_sections
            if section["kind"] != "选择题"
        }

        prompt_choice_section = next((section for section in prompt_sections if section["kind"] == "选择题"), None)
        answer_choice_section = next((section for section in answer_sections if section["kind"] == "选择题"), None)
        if prompt_choice_section:
            parsed_answers = parse_choice_answers(answer_choice_section["body"] if answer_choice_section else [])
            for raw_q in parse_choice_questions(prompt_choice_section["body"]):
                if not raw_q["options"]:
                    continue
                choice_count += 1
                answer_item = parsed_answers.get((raw_q["question_type"], raw_q["number"]), {})
                if not answer_item:
                    same_number = [
                        value for (answer_type, answer_number), value in parsed_answers.items()
                        if answer_number == raw_q["number"]
                    ]
                    if len(same_number) == 1:
                        answer_item = same_number[0]
                choice_questions.append({
                    "id": f"{chap_id}_choice_{choice_count:03d}",
                    "chapter_id": chap_id,
                    "title": raw_q["text"],
                    "options": raw_q["options"],
                    "answer": answer_item.get("answer", ""),
                    "explain": answer_item.get("explain", ""),
                    "isEssay": False,
                    "question_type": raw_q["question_type"],
                })

        for section in prompt_sections:
            if section["kind"] not in {"名词解释", "填空题", "简答题", "病例分析题"}:
                continue
            question_text = normalize_section_body(section["body"])
            answer_text = answer_by_kind.get(section["kind"], "")
            if not question_text:
                continue
            essay_count += 1
            essay_questions.append({
                "id": f"{chap_id}_essay_{essay_count:03d}",
                "chapter_id": chap_id,
                "type": "essay",
                "isEssay": True,
                "content": f"{chapter_label}：{section['kind']}\n{question_text}",
                "answer": answer_text,
                "explanation": "",
            })

    catalog = [{
        "chapter_id": "surgery_foundation",
        "parent_id": "0",
        "title": "外科学基础",
        "children": catalog_children,
    }]

    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "外科学基础_目录.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    (output_dir / "外科学基础_选择题.json").write_text(json.dumps(choice_questions, ensure_ascii=False, indent=2), encoding="utf-8")
    (output_dir / "外科学基础_大题.json").write_text(json.dumps(essay_questions, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps({
        "chapters": len(catalog_children),
        "choice_questions": len(choice_questions),
        "choice_without_answer": sum(1 for item in choice_questions if not item["answer"]),
        "choice_with_explain": sum(1 for item in choice_questions if item["explain"]),
        "essay_questions": len(essay_questions),
        "essay_without_answer": sum(1 for item in essay_questions if not item["answer"]),
        "output_dir": str(output_dir.resolve()),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    build()
