import json
import re
import sys
from pathlib import Path


CN_NUM = {
    "一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
    "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
}


BOOK_ID = "lab_diagnosis"
BOOK_TITLE = "实验诊断"


def clean_line(line):
    line = re.sub(r"^#+\s*", "", line.strip())
    line = re.sub(r"QQ\\wx:\s*\d+", "", line, flags=re.I)
    line = re.sub(r"QQ[:：]?\s*\d+", "", line, flags=re.I)
    return re.sub(r"\s+", " ", line).strip()


def compact(lines):
    return "\n".join(clean_line(line) for line in lines if clean_line(line)).strip()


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


def structured_compact(lines):
    text = "\n".join(clean_line(line) for line in trim_tail_noise_lines(lines) if clean_line(line)).strip()
    return html_tables_to_markdown(text)


def html_tables_to_markdown(text):
    def convert(match):
        table = match.group(0)
        row_matches = re.findall(r"<tr>(.*?)</tr>", table, flags=re.I | re.S)
        rows = []
        for row in row_matches:
            cells = [
                re.sub(r"<[^>]+>", "", cell).strip()
                for cell in re.findall(r"<td>(.*?)</td>", row, flags=re.I | re.S)
            ]
            if cells:
                rows.append(cells)
        if not rows:
            return table
        width = max(len(row) for row in rows)
        rows = [row + [""] * (width - len(row)) for row in rows]
        header = rows[0]
        body = rows[1:] or [[""] * width]
        parts = [
            "| " + " | ".join(header) + " |",
            "| " + " | ".join(["---"] * width) + " |",
        ]
        parts.extend("| " + " | ".join(row) + " |" for row in body)
        return "\n" + "\n".join(parts) + "\n"

    return re.sub(r"<table>.*?</table>", convert, text, flags=re.I | re.S).strip()


def chapter_number(title):
    match = re.search(r"第([一二三四五六七八九十]+)章", title)
    return CN_NUM.get(match.group(1), 0) if match else 0


def section_number(title):
    match = re.search(r"第([一二三四五六七八九十]+)节", title)
    return CN_NUM.get(match.group(1), 0) if match else 0


def find_next_heading(lines, start):
    for index in range(start, len(lines)):
        if lines[index].lstrip().startswith("#"):
            text = clean_line(lines[index])
            if text:
                return index, text
    return None, ""


def find_heading(lines, start, end, patterns):
    if isinstance(patterns, str):
        patterns = (patterns,)
    for index in range(start, end):
        if not lines[index].lstrip().startswith("#"):
            continue
        text = clean_line(lines[index])
        if any(re.search(pattern, text) for pattern in patterns):
            return index
    return -1


def is_chapter_heading(text):
    return re.fullmatch(r"第[一二三四五六七八九十]+章", clean_line(text)) is not None


def is_section_heading(text):
    return re.match(r"第[一二三四五六七八九十]+节\b", clean_line(text)) is not None


def section_kind(title):
    text = clean_line(title)
    if "名词解释" in text:
        return "名词解释"
    if "填空" in text:
        return "填空题"
    if "问答" in text:
        return "问答题"
    if "简答" in text:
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


def normalize_prompt_body(lines):
    text = "\n".join(trim_tail_noise_lines(lines))
    items = parse_numbered_items(text)
    if items:
        return format_numbered_items(items)
    return compact(trim_tail_noise_lines(lines))


def normalize_answer_body(lines):
    return structured_compact(lines)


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


def normalize_qtype(value):
    text = clean_line(value)
    text = text.strip("【】")
    if "A3" in text or "A4" in text:
        return "A3/A4型题"
    if "B1" in text or "B2" in text:
        return "B1/B2型题"
    return text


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
            q_type = normalize_qtype(type_match.group(1).strip())
            current_keys = []
            continue
        if re.search(r"试题分析\s*[:：]", line):
            before, after = re.split(r"试题分析\s*[:：]", line, maxsplit=1)
        else:
            before, after = line, ""
        pairs = re.findall(r"(?<![A-Za-z0-9])(\d+)\.\s*([A-E]+)", before.upper())
        if pairs:
            current_keys = []
            for number, answer in pairs:
                key = (q_type, int(number))
                answer_map[key] = {"answer": normalize_answer(answer), "explain": ""}
                current_keys.append(key)
            append_analysis(after)
        elif current_keys:
            append_analysis(line)
    return answer_map


def find_answer(answer_map, q_type, number):
    direct = answer_map.get((q_type, number))
    if direct:
        return direct
    grouped = answer_map.get((normalize_qtype(q_type), number))
    if grouped:
        return grouped
    same_number = [value for (_, answer_number), value in answer_map.items() if answer_number == number]
    if len(same_number) == 1:
        return same_number[0]
    return {}


def discover_chapters(lines):
    chapters = []
    for index, raw in enumerate(lines):
        text = clean_line(raw)
        if not is_chapter_heading(text):
            continue
        title_index, title = find_next_heading(lines, index + 1)
        chapters.append({
            "start": index,
            "title_index": title_index,
            "marker": text,
            "title": title,
            "number": chapter_number(text),
        })
    return [chapter for chapter in chapters if chapter["number"]]


def discover_units(lines, chapter, chapter_end):
    unit_starts = []
    for index in range(chapter["title_index"] + 1, chapter_end):
        text = clean_line(lines[index])
        if lines[index].lstrip().startswith("#") and is_section_heading(text):
            unit_starts.append((index, text))

    if not unit_starts:
        return [{
            "start": chapter["title_index"] + 1,
            "end": chapter_end,
            "label": f'{chapter["marker"]} {chapter["title"]}',
        }]

    units = []
    for idx, (start, label) in enumerate(unit_starts):
        end = unit_starts[idx + 1][0] if idx + 1 < len(unit_starts) else chapter_end
        units.append({
            "start": start + 1,
            "end": end,
            "label": f'{chapter["marker"]} {chapter["title"]}：{label}',
        })
    return units


def build():
    source = Path(sys.argv[1])
    output_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else Path.cwd()
    lines = source.read_text(encoding="utf-8").splitlines()
    chapters = discover_chapters(lines)

    catalog_children = []
    choice_questions = []
    essay_questions = []

    for chapter_index, chapter in enumerate(chapters, 1):
        chapter_end = chapters[chapter_index]["start"] if chapter_index < len(chapters) else len(lines)
        chap_id = f"{BOOK_ID}_ch{chapter_index:02d}"
        chapter_label = f'{chapter["marker"]} {chapter["title"]}'
        catalog_children.append({
            "chapter_id": chap_id,
            "parent_id": BOOK_ID,
            "title": chapter_label,
        })

        essay_count = 0
        choice_count = 0

        for unit in discover_units(lines, chapter, chapter_end):
            learning_start = find_heading(lines, unit["start"], unit["end"], (r"^【学习要求】$", r"^【学习目标】$"))
            exercise_start = find_heading(lines, unit["start"], unit["end"], r"^【习题】$")
            answer_start = find_heading(lines, unit["start"], unit["end"], r"^参考答案$")

            if learning_start != -1:
                learning_end = exercise_start if exercise_start != -1 else unit["end"]
                body = compact(lines[learning_start + 1:learning_end])
                if body:
                    essay_count += 1
                    essay_questions.append({
                        "id": f"{chap_id}_essay_{essay_count:03d}",
                        "chapter_id": chap_id,
                        "type": "essay",
                        "isEssay": True,
                        "content": f'{unit["label"]}：学习要求\n{body}',
                        "answer": "",
                        "explanation": "",
                    })

            if exercise_start == -1 or answer_start == -1:
                continue

            prompt_sections = collect_sections(lines, exercise_start + 1, answer_start)
            answer_sections = collect_sections(lines, answer_start + 1, unit["end"])
            answer_by_kind = {
                section["kind"]: normalize_answer_body(section["body"])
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
                    answer_item = find_answer(
                        parsed_answers,
                        normalize_qtype(raw_q["question_type"]),
                        raw_q["number"],
                    )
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
                if section["kind"] not in {"名词解释", "填空题", "问答题", "简答题", "病例分析题"}:
                    continue
                question_text = normalize_prompt_body(section["body"])
                answer_text = answer_by_kind.get(section["kind"], "")
                if not question_text:
                    continue
                essay_count += 1
                essay_questions.append({
                    "id": f"{chap_id}_essay_{essay_count:03d}",
                    "chapter_id": chap_id,
                    "type": "essay",
                    "isEssay": True,
                    "content": f'{unit["label"]}：{section["kind"]}\n{question_text}',
                    "answer": answer_text,
                    "explanation": "",
                })

    catalog = [{
        "chapter_id": BOOK_ID,
        "parent_id": "0",
        "title": BOOK_TITLE,
        "children": catalog_children,
    }]

    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "实验诊断_目录.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    (output_dir / "实验诊断_选择题.json").write_text(json.dumps(choice_questions, ensure_ascii=False, indent=2), encoding="utf-8")
    (output_dir / "实验诊断_大题.json").write_text(json.dumps(essay_questions, ensure_ascii=False, indent=2), encoding="utf-8")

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
