import type { CodeRepoInfo, DocKind, DocSummary } from "../docs/types.js";
import type { ChecklistResults } from "../pages/checklistStore.js";
import type { ProjectDetail } from "../projects/projectView.js";

export const EXPORT_DATA_ELEMENT_ID = "timthink-export";

export interface ExportDoc {
  path: string;
  title: string;
  kind: DocKind;
  codeRepo: string;
  status: string | null;
  date: string | null;
  raw: string;
}

export interface ProjectExport {
  kind: "project";
  detail: ProjectDetail;
  pagePath: string;
  docs: ExportDoc[];
  checklists: Record<string, ChecklistResults>;
  publishedAt: string;
  expiresAt: string;
}

export interface DocExport {
  kind: "doc";
  doc: ExportDoc;
  repoLink: CodeRepoInfo | null;
  publishedAt: string;
  expiresAt: string;
}

export function toExportDoc(
  doc: Pick<DocSummary, "path" | "title" | "kind" | "codeRepo" | "status" | "date">,
  raw: string,
) {
  const { path, title, kind, codeRepo, status, date } = doc;
  return { path, title, kind, codeRepo, status, date, raw };
}
