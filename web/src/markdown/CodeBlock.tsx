import type { Root } from "hast";
import { Check, Copy } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useToast } from "../lib/toast";
import { codeBlockHast } from "./codeBlockHast";
import { hastToReact } from "./hastToReact";

const COPIED_FEEDBACK_MS = 1500;

interface CodeBlockProps {
  code: string;
  lang: string;
  sourceProps: Record<string, string>;
  contentStart: number | null;
  contentEnd: number | null;
}

export function CodeBlock({ code, lang, sourceProps, contentStart, contentEnd }: CodeBlockProps) {
  const [highlighted, setHighlighted] = useState<Root | null>(null);

  useEffect(() => {
    let cancelled = false;
    setHighlighted(null);
    import("./highlight")
      .then(({ highlightToHast }) => highlightToHast(code, lang))
      .then((tree) => {
        if (!cancelled) setHighlighted(tree);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [code, lang]);

  const tree = useMemo(() => {
    const span = contentStart !== null && contentEnd !== null ? { start: contentStart, end: contentEnd } : null;
    return codeBlockHast(highlighted, code, span);
  }, [highlighted, code, contentStart, contentEnd]);

  return (
    <div className="fence code-block shiki-tokens" {...sourceProps}>
      {lang ? <span className="code-block-lang">{lang}</span> : null}
      <CopyCodeButton code={code} />
      {hastToReact(tree)}
    </div>
  );
}

function CopyCodeButton({ code }: { code: string }) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      toast("Couldn't copy to the clipboard", "bad");
    }
  };
  return (
    <button
      type="button"
      className={`code-block-copy ${copied ? "is-copied" : ""}`}
      onClick={() => void copy()}
      aria-label={copied ? "Copied" : "Copy code"}
      title={copied ? "Copied" : "Copy code"}
    >
      {copied ? <Check className="size-3.5 text-ok" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
    </button>
  );
}
