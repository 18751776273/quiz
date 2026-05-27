import { useEffect, useRef, useState } from "react";
import { MarkdownText } from "./MarkdownText";

const blockTags = new Set(["P", "DIV", "SECTION", "ARTICLE"]);

const normalizeLines = (text = "") =>
  String(text || "")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .trim();

const nodeToMarkdown = (node) => {
  if (!node) return "";

  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent || "";
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return "";

  const tag = node.tagName;
  const children = Array.from(node.childNodes).map(nodeToMarkdown).join("");
  const compact = children.trim();

  if (tag === "BR") return "\n";
  if (tag === "STRONG" || tag === "B") return compact ? `**${compact}**` : "";
  if (tag === "EM" || tag === "I") return compact ? `*${compact}*` : "";
  if (tag === "CODE") return compact ? `\`${compact}\`` : "";
  if (tag === "H1") return compact ? `# ${compact}\n\n` : "";
  if (tag === "H2") return compact ? `## ${compact}\n\n` : "";
  if (tag === "H3") return compact ? `### ${compact}\n\n` : "";
  if (tag === "LI") return compact ? `- ${compact}\n` : "";
  if (tag === "UL" || tag === "OL") return compact ? `${children}\n` : "";
  if (blockTags.has(tag)) return compact ? `${compact}\n\n` : "\n";

  return children;
};

const htmlToMarkdown = (element) =>
  normalizeLines(Array.from(element?.childNodes || []).map(nodeToMarkdown).join(""));

export const InlineMarkdownEditor = ({ value, onChange, className = "", placeholder = "" }) => {
  const rootRef = useRef(null);
  const focusedRef = useRef(false);
  const [renderValue, setRenderValue] = useState(value || "");
  const [toolbar, setToolbar] = useState(null);

  useEffect(() => {
    if (!focusedRef.current) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRenderValue(value || "");
    }
  }, [value]);

  const updateValueFromDom = () => {
    const next = htmlToMarkdown(rootRef.current);
    onChange?.(next);
  };

  const updateToolbar = () => {
    const root = rootRef.current;
    const selection = window.getSelection();
    if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setToolbar(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
      setToolbar(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (!rect.width && !rect.height) {
      setToolbar(null);
      return;
    }

    setToolbar({
      top: Math.max(12, rect.top - 48),
      left: Math.min(window.innerWidth - 176, Math.max(12, rect.left + rect.width / 2 - 88)),
    });
  };

  const runCommand = (command, valueArg = null) => {
    document.execCommand(command, false, valueArg);
    updateValueFromDom();
    updateToolbar();
  };

  return (
    <div className="relative">
      <div
        ref={rootRef}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onFocus={() => {
          focusedRef.current = true;
        }}
        onInput={updateValueFromDom}
        onMouseUp={updateToolbar}
        onKeyUp={updateToolbar}
        onBlur={() => {
          const next = htmlToMarkdown(rootRef.current);
          focusedRef.current = false;
          setRenderValue(next);
          window.setTimeout(() => setToolbar(null), 150);
        }}
        className={`inline-md-editor outline-none ${className}`}
      >
        {renderValue ? <MarkdownText>{renderValue}</MarkdownText> : null}
      </div>

      {toolbar && (
        <div
          className="fixed z-[70] inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-1.5 py-1 shadow-xl"
          style={{ top: toolbar.top, left: toolbar.left }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button type="button" className="inline-md-tool font-bold" onClick={() => runCommand("bold")}>
            B
          </button>
          <button type="button" className="inline-md-tool italic" onClick={() => runCommand("italic")}>
            I
          </button>
          <button type="button" className="inline-md-tool text-xs font-bold" onClick={() => runCommand("formatBlock", "h2")}>
            H2
          </button>
          <button type="button" className="inline-md-tool" onClick={() => runCommand("insertUnorderedList")}>
            •
          </button>
        </div>
      )}
    </div>
  );
};
