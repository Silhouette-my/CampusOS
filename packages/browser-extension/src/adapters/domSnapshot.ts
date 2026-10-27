import type { SupportedSource } from "../protocol.js";

export type ZdbkDomSnapshot = {
  kind: "zdbk.applications.v1";
  attemptedAt: string;
  observedAt: string;
  applications: Array<{
    applicationId: string;
    title: string;
    rawStatus: string | null;
    status: "unknown" | "draft" | "submitted" | "processing" | "approved" | "rejected";
  }>;
};

export type PtaDomSnapshot = {
  kind: "pta.assignments.v1";
  attemptedAt: string;
  observedAt: string;
  assignments: Array<{
    sourceId: string;
    title: string;
    courseName: string;
    dueAt: string | null;
    submissionStatus: "submitted" | "pending" | "unknown";
    rawSubmissionStatus: string | null;
    rawScore: string | null;
  }>;
};

export type SiteDomSnapshot = ZdbkDomSnapshot | PtaDomSnapshot;
export type SiteDomPageCapture = { origin: string; pathname: string; title: string; snapshot: SiteDomSnapshot };

/**
 * Runs only after an explicit popup action against the active top-frame page.
 * The function is deliberately self-contained because Chromium serializes it
 * into the page's isolated execution world.
 */
export function readSemanticSiteSnapshot(source: SupportedSource): SiteDomPageCapture {
  const attemptedAt = new Date().toISOString();
  const forbiddenTags = new Set(["SCRIPT", "STYLE", "PRE", "CODE", "TEXTAREA", "INPUT", "SELECT", "OPTION", "BUTTON", "IFRAME", "SVG"]);
  const visible = (element: Element) => {
    for (let current: Element | null = element; current; current = current.parentElement) {
      if (current.hasAttribute("hidden") || current.hasAttribute("inert") || current.getAttribute("aria-hidden") === "true") return false;
      const style = window.getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse" || style.opacity === "0") return false;
    }
    return true;
  };
  const text = (element: Element | null | undefined): string => {
    if (!element || !visible(element) || forbiddenTags.has(element.tagName) || element.getAttribute("contenteditable") === "true") return "";
    let result = "";
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType === 3) result += child.textContent ?? "";
      else if (child.nodeType === 1) result += text(child as Element);
    }
    return result.replace(/\s+/g, " ").trim();
  };
  const canonical = (value: string) => value.toLocaleLowerCase().replace(/[\s:：*_-]/g, "");
  const aliases = source === "zdbk" ? {
    id: ["申请编号", "办件编号", "流水号", "申请单号", "编号"],
    title: ["事项名称", "申请事项", "事项", "申请名称", "标题"],
    status: ["办理状态", "审批状态", "申请状态", "状态"]
  } : {
    id: ["作业编号", "习题集编号", "活动编号", "编号"],
    title: ["作业名称", "习题集名称", "活动名称", "作业", "标题"],
    course: ["课程名称", "课程", "课程名"],
    due: ["截止时间", "截止日期", "截止", "到期时间"],
    status: ["提交状态", "完成状态", "作答状态", "状态"],
    score: ["得分", "成绩", "分数"]
  };
  const headerIndex = (headers: string[], names: string[]) => headers.findIndex((header) => names.includes(canonical(header)));
  const tables = Array.from(document.querySelectorAll("table"));
  const rows: Array<{ headers: string[]; values: string[]; cells: Element[] }> = [];
  for (const table of tables) {
    const headerRow = table.querySelector("thead tr") ?? Array.from(table.querySelectorAll("tr")).find((row) => row.querySelector("th"));
    if (!headerRow) continue;
    const headers = Array.from(headerRow.children).filter((cell) => cell.tagName === "TH" || cell.tagName === "TD").map(text);
    const idColumn = headerIndex(headers, aliases.id);
    const titleColumn = headerIndex(headers, aliases.title);
    const statusColumn = headerIndex(headers, aliases.status);
    const courseColumn = source === "pta" ? headerIndex(headers, aliases.course!) : -1;
    if (titleColumn < 0 || (source === "zdbk" && statusColumn < 0) || (source === "pta" && courseColumn < 0)) continue;
    const dataRows = Array.from(table.querySelectorAll("tbody tr")).length
      ? Array.from(table.querySelectorAll("tbody tr"))
      : Array.from(table.querySelectorAll("tr")).filter((row) => row !== headerRow && !row.querySelector("th"));
    for (const row of dataRows) {
      if (!visible(row)) continue;
      const cells = Array.from(row.children).filter((cell) => cell.tagName === "TD");
      if (cells.length !== headers.length) continue;
      const allowedColumns = new Set([idColumn, titleColumn, statusColumn, courseColumn,
        source === "pta" ? headerIndex(headers, aliases.due!) : -1,
        source === "pta" ? headerIndex(headers, aliases.score!) : -1].filter((index) => index >= 0));
      const values = cells.map((cell, index) => allowedColumns.has(index) ? text(cell) : "");
      if (values.every((cell) => cell.length === 0)) continue;
      rows.push({ headers, values, cells });
      if (rows.length > 100) throw new Error("TOO_MANY_RECORDS");
    }
  }
  if (rows.length === 0) throw new Error("UNSUPPORTED_LAYOUT");
  const sameOriginPathId = (cell: Element | undefined) => {
    const link = Array.from(cell?.querySelectorAll("a[href]") ?? []).find(visible);
    const href = link?.getAttribute("href");
    if (!href) return null;
    try {
      const url = new URL(href, window.location.href);
      return url.origin === window.location.origin && url.search === "" && url.hash === "" &&
        url.pathname !== "/" && url.pathname !== window.location.pathname && url.pathname.length <= 128
        ? url.pathname : null;
    } catch {
      return null;
    }
  };
  const checkedText = (value: string | null | undefined, maximum: number) => {
    const clean = value?.trim() ?? "";
    if (!clean || clean.length > maximum) throw new Error("INVALID_SITE_RECORD");
    return clean;
  };
  const explicitDueAt = (value: string | undefined) => {
    const raw = value?.trim() ?? "";
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.exec(raw);
    if (!match) return null;
    const [, date, hour, minute, second = "0", zone] = match;
    const calendarDate = new Date(`${date}T00:00:00.000Z`);
    if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date ||
      Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
    if (zone !== "Z" && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return null;
    const epoch = Date.parse(raw);
    return Number.isFinite(epoch) ? new Date(epoch).toISOString() : null;
  };
  if (source === "zdbk") {
    const ids = new Set<string>();
    const applications = rows.map(({ headers, values, cells }) => {
      const id = headerIndex(headers, aliases.id!);
      const title = headerIndex(headers, aliases.title);
      const status = headerIndex(headers, aliases.status);
      const applicationId = checkedText(values[id] || sameOriginPathId(cells[title]), 128);
      const applicationTitle = checkedText(values[title], 512);
      const rawStatus = values[status]?.trim() || null;
      if (rawStatus && rawStatus.length > 512) throw new Error("INVALID_SITE_RECORD");
      if (ids.has(applicationId)) throw new Error("DUPLICATE_SITE_RECORD");
      ids.add(applicationId);
      const normalized = canonical(rawStatus ?? "");
      const stage: ZdbkDomSnapshot["applications"][number]["status"] = normalized === "草稿" ? "draft"
        : ["已提交", "申请已提交", "提交成功"].includes(normalized) ? "submitted"
          : ["审核中", "审批中", "待审核", "处理中", "办理中"].includes(normalized) ? "processing"
            : ["审批通过", "审核通过"].includes(normalized) ? "approved"
              : ["已驳回", "审批驳回", "审核驳回", "审批不通过", "审核不通过", "不予通过"].includes(normalized) ? "rejected" : "unknown";
      return { applicationId, title: applicationTitle, rawStatus, status: stage };
    });
    return {
      origin: window.location.origin, pathname: window.location.pathname, title: document.title,
      snapshot: { kind: "zdbk.applications.v1", attemptedAt, observedAt: attemptedAt, applications }
    };
  }
  const ids = new Set<string>();
  const assignments = rows.map(({ headers, values, cells }) => {
    const id = headerIndex(headers, aliases.id!);
    const title = headerIndex(headers, aliases.title);
    const course = headerIndex(headers, aliases.course!);
    const due = headerIndex(headers, aliases.due!);
    const status = headerIndex(headers, aliases.status);
    const score = headerIndex(headers, aliases.score!);
    const assignmentTitle = checkedText(values[title], 512);
    const courseName = checkedText(values[course], 512);
    const sourceId = checkedText((id >= 0 ? values[id] : "") || sameOriginPathId(cells[title]), 128);
    if (ids.has(sourceId)) throw new Error("DUPLICATE_SITE_RECORD");
    ids.add(sourceId);
    const rawSubmissionStatus = status >= 0 ? values[status]?.trim() || null : null;
    if (rawSubmissionStatus && rawSubmissionStatus.length > 512) throw new Error("INVALID_SITE_RECORD");
    const normalizedStatus = canonical(rawSubmissionStatus ?? "");
    const submissionStatus: PtaDomSnapshot["assignments"][number]["submissionStatus"] = ["已提交", "提交成功"].includes(normalizedStatus) ? "submitted"
      : ["未提交", "待提交"].includes(normalizedStatus) ? "pending" : "unknown";
    const dueAt = explicitDueAt(due >= 0 ? values[due] : undefined);
    const rawScore = score >= 0 ? values[score]?.trim() || null : null;
    if (rawScore && rawScore.length > 128) throw new Error("INVALID_SITE_RECORD");
    return { sourceId, title: assignmentTitle, courseName, dueAt, submissionStatus, rawSubmissionStatus, rawScore };
  });
  return {
    origin: window.location.origin, pathname: window.location.pathname, title: document.title,
    snapshot: { kind: "pta.assignments.v1", attemptedAt, observedAt: attemptedAt, assignments }
  };
}
