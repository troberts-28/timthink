import type { Element, Root } from "hast";
import type { ComponentProps } from "react";
import { memo, useMemo } from "react";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { SuggestionDiff } from "../review/SuggestionDiff";
import { dataAttribute, hastToReact } from "./hastToReact";

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkRehype).use(rehypeSuggestionBlocks);

export const CommentMarkdown = memo(function CommentMarkdown({
  markdown,
  suggestionBefore = null,
  className = "",
}: {
  markdown: string;
  suggestionBefore?: string | null;
  className?: string;
}) {
  const hast = useMemo(() => processor.runSync(processor.parse(markdown), markdown), [markdown]);
  return (
    <div className={`comment-body ${className}`}>
      {hastToReact(hast, {
        a: ExternalLink,
        div: (props) => <SuggestionOrDiv before={suggestionBefore} {...props} />,
      })}
    </div>
  );
});

function ExternalLink(props: ComponentProps<"a">) {
  return <a {...props} target="_blank" rel="noreferrer" />;
}

function SuggestionOrDiv({ before, ...props }: ComponentProps<"div"> & { before: string | null }) {
  const after = dataAttribute(props, "data-suggestion");
  if (after === undefined) return <div {...props} />;
  return (
    <figure className="comment-suggestion">
      <figcaption>Suggested change</figcaption>
      {before === null ? (
        <pre>
          <code>{after}</code>
        </pre>
      ) : (
        <SuggestionDiff before={before} after={after} />
      )}
    </figure>
  );
}

function rehypeSuggestionBlocks() {
  return (tree: Root): void => {
    visit(tree, "element", (node, index, parent) => {
      if (node.tagName !== "pre" || !parent || index === undefined) return;
      const [code] = node.children;
      if (code?.type !== "element" || !isSuggestionCode(code)) return;
      parent.children[index] = {
        type: "element",
        tagName: "div",
        properties: { dataSuggestion: textOf(code).replace(/\n$/, "") },
        children: [],
      };
      return SKIP;
    });
  };
}

function isSuggestionCode(code: Element) {
  const classNames = code.properties.className;
  return Array.isArray(classNames) && classNames.includes("language-suggestion");
}

function textOf(node: Element): string {
  return node.children
    .map((child) => (child.type === "text" ? child.value : child.type === "element" ? textOf(child) : ""))
    .join("");
}
