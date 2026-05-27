import json
import re
import sys
from pathlib import Path


CN_NUM = {
    "一": 1,
    "二": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
    "十": 10,
    "十一": 11,
    "十二": 12,
    "十三": 13,
    "十四": 14,
    "十五": 15,
    "十六": 16,
    "十七": 17,
    "十八": 18,
    "十九": 19,
    "二十": 20,
}


def clean_line(line):
    line = line.strip()
    line = re.sub(r"^#+\s*", "", line)
    return re.sub(r"\s+", " ", line).strip()


def compact(lines):
    return "\n".join(clean_line(line) for line in lines if clean_line(line)).strip()


def is_heading(line, pattern):
    return bool(re.search(pattern, clean_line(line)))


def chapter_number(title):
    match = re.search(r"第([一二三四五六七八九十]+)章", title)
    if not match:
        return 0
    return CN_NUM.get(match.group(1), 0)


def find_next_heading(lines, start):
    for index in range(start, len(lines)):
        if lines[index].lstrip().startswith("#"):
            text = clean_line(lines[index])
            if text:
                return index, text
    return None, ""


def find_heading(lines, start, end, pattern):
    for index in range(start, end):
        if lines[index].lstrip().startswith("#") and is_heading(lines[index], pattern):
            return index
    return -1


def find_all_headings(lines, start, end, pattern):
    return [
        index
        for index in range(start, end)
        if lines[index].lstrip().startswith("#") and is_heading(lines[index], pattern)
    ]


def parse_answer_map(text):
    answer_map = {}
    for number, answer in re.findall(r"(\d+)\.\s*([A-Z]+)", text.upper()):
        answer_map[int(number)] = ",".join(dict.fromkeys(answer))
    return answer_map


def option_segments(line):
    matches = list(re.finditer(r"(?<!\S)([A-Z])\.\s*", line))
    segments = []
    for index, match in enumerate(matches):
        key = match.group(1)
        value_start = match.end()
        value_end = matches[index + 1].start() if index + 1 < len(matches) else len(line)
        value = line[value_start:value_end].strip()
        if key and value:
            segments.append((key, value))
    return segments


def strip_tail_noise(text):
    lines = text.splitlines()
    while lines:
        tail = lines[-1].strip()
        if re.fullmatch(r"[\u4e00-\u9fff（）()·\s]{2,40}", tail) and not re.search(
            r"[，。；：、！？:;,.!?①②③④⑤⑥⑦⑧⑨⑩]", tail
        ):
            lines.pop()
            continue
        break
    return "\n".join(lines).strip()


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
            if last_option and not re.match(r"^\d+\.", line):
                current["options"][last_option] = f"{current['options'][last_option]} {line}".strip()
            else:
                current["text"] = f"{current['text']}\n{line}".strip()
        elif group_stem:
            group_stem = f"{group_stem}\n{line}".strip()

    finish()
    return questions


def parse_numbered_blocks(lines):
    blocks = {}
    current_number = None
    current_lines = []

    def finish():
        if current_number is not None:
            blocks[current_number] = compact(current_lines)

    for raw in lines:
        line = clean_line(raw)
        if not line:
            continue
        match = re.match(r"^(\d+)\.\s*(.*)$", line)
        if match:
            finish()
            current_number = int(match.group(1))
            current_lines = [match.group(2).strip()]
        elif current_number is not None:
            current_lines.append(line)
    finish()
    return blocks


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


def section_kind(title):
    text = clean_line(title)
    if "名词解释" in text:
        return "名词解释"
    if "填空" in text:
        return "填空题"
    if "简答题" in text:
        return "简答题"
    if "选择题" in text:
        return "选择题"
    return ""


def collect_review_sections(lines, start, end):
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
        sections.append(
            {
                "start": section_start,
                "end": section_end,
                "kind": kind,
                "title": title,
                "body": lines[section_start + 1 : section_end],
            }
        )
    return sections


def normalize_section_body(lines):
    text = "\n".join(trim_tail_noise_lines(lines))
    items = parse_numbered_items(text)
    if items:
        return format_numbered_items(items)
    return compact(lines)


def split_first_line(block):
    parts = block.split("\n", 1)
    question = parts[0].strip()
    answer = parts[1].strip() if len(parts) > 1 else ""
    return question, answer


def unit_label(lines, chapter_start, unit_start, chapter_title):
    label = chapter_title
    for index in range(chapter_start, unit_start):
        text = clean_line(lines[index])
        if re.match(r"^第[一二三四五六七八九十]+节\s+", text):
            label = f"{chapter_title} {text}"
    return label


def build():
    source = Path(sys.argv[1])
    output_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else Path.cwd()
    lines = source.read_text(encoding="utf-8").splitlines()

    chapter_starts = []
    for index, raw in enumerate(lines):
        text = clean_line(raw)
        if re.fullmatch(r"第[一二三四五六七八九十]+章", text):
            title_index, title = find_next_heading(lines, index + 1)
            if title_index is not None:
                chapter_starts.append((index, title_index, text, title))

    catalog_children = []
    choice_questions = []
    essay_questions = []

    for chapter_pos, (chapter_start, title_index, chapter_marker, chapter_title) in enumerate(chapter_starts, 1):
        chapter_end = chapter_starts[chapter_pos][0] if chapter_pos < len(chapter_starts) else len(lines)
        chap_id = f"imaging_ch{chapter_pos:02d}"
        catalog_children.append(
            {
                "chapter_id": chap_id,
                "parent_id": "imaging",
                "title": f"{chapter_marker} {chapter_title}",
            }
        )

        unit_starts = find_all_headings(lines, title_index + 1, chapter_end, r"^一、学习目标$")
        if not unit_starts:
            unit_starts = [title_index + 1]

        chapter_choice_count = 0
        chapter_essay_count = 0

        for unit_index, unit_start in enumerate(unit_starts):
            unit_end = unit_starts[unit_index + 1] if unit_index + 1 < len(unit_starts) else chapter_end
            label = unit_label(lines, chapter_start, unit_start, f"{chapter_marker} {chapter_title}")

            objective_start = unit_start
            focus_start = find_heading(lines, objective_start + 1, unit_end, r"^二、重点")
            review_start = find_heading(lines, objective_start + 1, unit_end, r"^三、复习思考题$")
            answer_start = find_heading(lines, objective_start + 1, unit_end, r"^四、参考答案$")

            if focus_start != -1:
                objective = compact(lines[objective_start + 1 : focus_start])
                if objective:
                    chapter_essay_count += 1
                    essay_questions.append(
                        {
                            "id": f"{chap_id}_essay_{chapter_essay_count:03d}",
                            "chapter_id": chap_id,
                            "type": "essay",
                            "isEssay": True,
                            "content": f"{label}：学习目标\n{objective}",
                            "answer": "",
                            "explanation": "",
                        }
                    )

            if focus_start != -1 and review_start != -1:
                focus = compact(lines[focus_start + 1 : review_start])
                if focus:
                    chapter_essay_count += 1
                    essay_questions.append(
                        {
                            "id": f"{chap_id}_essay_{chapter_essay_count:03d}",
                            "chapter_id": chap_id,
                            "type": "essay",
                            "isEssay": True,
                            "content": f"{label}：重点和难点\n{focus}",
                            "answer": "",
                            "explanation": "",
                        }
                    )

            if answer_start == -1:
                continue

            prompt_sections = collect_review_sections(lines, review_start if review_start != -1 else unit_start, answer_start)
            answer_sections = collect_review_sections(lines, answer_start + 1, unit_end)
            answer_by_kind = {
                section["kind"]: normalize_section_body(section["body"])
                for section in answer_sections
                if section["kind"] != "选择题"
            }

            prompt_choice_section = next((section for section in prompt_sections if section["kind"] == "选择题"), None)
            if prompt_choice_section:
                prompt_choices = parse_choice_questions(prompt_choice_section["body"])
                answer_choice_section = next((section for section in answer_sections if section["kind"] == "选择题"), None)
                answer_map = parse_answer_map("\n".join(answer_choice_section["body"]) if answer_choice_section else "")

                for raw_q in prompt_choices:
                    if not raw_q["options"]:
                        continue
                    chapter_choice_count += 1
                    choice_questions.append(
                        {
                            "id": f"{chap_id}_choice_{chapter_choice_count:03d}",
                            "chapter_id": chap_id,
                            "title": raw_q["text"],
                            "options": raw_q["options"],
                            "answer": answer_map.get(raw_q["number"], ""),
                            "explain": "",
                            "isEssay": False,
                            "question_type": raw_q["question_type"],
                        }
                    )

            for section in prompt_sections:
                if section["kind"] not in {"名词解释", "填空题", "简答题"}:
                    continue
                question_text = normalize_section_body(section["body"])
                answer_text = strip_tail_noise(answer_by_kind.get(section["kind"], ""))
                if not question_text:
                    continue
                chapter_essay_count += 1
                essay_questions.append(
                    {
                        "id": f"{chap_id}_essay_{chapter_essay_count:03d}",
                        "chapter_id": chap_id,
                        "type": "essay",
                        "isEssay": True,
                        "content": f"{label}：{section['kind']}\n{question_text}",
                        "answer": answer_text,
                        "explanation": "",
                    }
                )

    catalog = [
        {
            "chapter_id": "imaging",
            "parent_id": "0",
            "title": "医学影像学",
            "children": catalog_children,
        }
    ]

    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "影像学_目录.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8")
    (output_dir / "影像学_选择题.json").write_text(json.dumps(choice_questions, ensure_ascii=False, indent=2), encoding="utf-8")
    (output_dir / "影像学_大题.json").write_text(json.dumps(essay_questions, ensure_ascii=False, indent=2), encoding="utf-8")

    print(
        json.dumps(
            {
                "chapters": len(catalog_children),
                "choice_questions": len(choice_questions),
                "choice_without_answer": sum(1 for item in choice_questions if not item["answer"]),
                "essay_questions": len(essay_questions),
                "essay_without_answer": sum(1 for item in essay_questions if not item["answer"]),
                "output_dir": str(output_dir.resolve()),
            },
            ensure_ascii=False,
            indent=2,
        )
    )


if __name__ == "__main__":
    build()
