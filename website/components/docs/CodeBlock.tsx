"use client";

import CodeSurface from "@/components/CodeSurface";

interface CodeBlockProps {
  code: string;
  language: string;
}

export default function CodeBlock({ code, language }: CodeBlockProps) {
  return <CodeSurface code={code} language={language} className="my-6" />;
}
