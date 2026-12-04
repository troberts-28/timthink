import { parseFrontmatter } from "../frontmatter.js";
import { type DocQuestion, questionsIn } from "../markdown/questionBlock.js";
import { docHash } from "../reviews/paths.js";

export interface DocContent {
  hash: string;
  questions: DocQuestion[];
  text: string;
}

export function analyzeContent(raw: string): DocContent {
  return { hash: docHash(raw), questions: questionsIn(raw), text: parseFrontmatter(raw).body };
}
