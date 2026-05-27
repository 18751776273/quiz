import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

const preserveNumberedMarkers = (value) =>
  String(value || "")
    .replace(/^(\s{0,3}\d+)\.\s/gm, "$1\\. ")
    .replace(/^(\s{0,3}\d+)\)\s/gm, "$1\\) ");

export const MarkdownText = ({ children, className = "" }) => (
  <div className={`markdown-body select-text ${className}`}>
    <ReactMarkdown
      remarkPlugins={[[remarkGfm, { singleTilde: false }], remarkMath]}
      rehypePlugins={[rehypeKatex]}
    >
      {preserveNumberedMarkers(children)}
    </ReactMarkdown>
  </div>
);
