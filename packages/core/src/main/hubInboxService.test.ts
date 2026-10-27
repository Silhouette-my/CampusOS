import { describe, expect, it, vi } from "vitest";
import { createInboxService, type LocalStateStorage, type PayloadCodec } from "./hubInboxService";
import { inboxRecordCandidates, proposeInboxCandidates } from "../../../shared/src/hubInboxCandidates";

const makeStorage = () => {
  const values = new Map<string, unknown>();
  const storage: LocalStateStorage = {
    loadHubLocalState: (accountId, key) => values.get(`${accountId}:${key}`) ?? null,
    saveHubLocalState: (accountId, key, value) => { values.set(`${accountId}:${key}`, value); },
    transaction: (operation) => operation()
  };
  return { storage, values };
};

const codec = (): PayloadCodec => ({
  encode: (text) => `sealed:${Buffer.from(text, "utf8").toString("base64")}`,
  decode: (text) => {
    if (!text.startsWith("sealed:")) throw new Error("not encrypted");
    return Buffer.from(text.slice("sealed:".length), "base64").toString("utf8");
  }
});

const input = (text = "交报告 2026-10-20T18:00:00+08:00") => ({
  text, title: "物理实验报告", source: "manual" as const,
  sourceRef: "https://example.edu/course/physics?token=private#selection"
});

describe("Hub Inbox service", () => {
  it("keeps long existing captures usable and stores only checked candidate evidence when supplied", () => {
    const { storage } = makeStorage();
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");
    const longInput = input(Array.from({ length: 30 }, (_, index) => `第${index + 1}段原文`).join("\n"));
    expect(service.mutate("account-a", { kind: "confirm", input: longInput }, []).records[0]?.text).toBe(longInput.text);
    const capture = input("【物理】提交实验报告\n【数学】完成练习");
    const proposals = proposeInboxCandidates(capture);
    const saved = service.mutate("account-a", { kind: "confirm", input: capture, candidates: proposals }, []);
    const record = saved.records.at(-1)!;
    expect(record.candidates).toHaveLength(2);
    expect(record.candidates?.[0]).toMatchObject({ id: expect.any(String), title: "提交实验报告", scheduledTaskId: null });
    const before = service.load("account-a");
    for (const candidates of [
      [{ ...proposals[0], evidence: { start: 0, end: 3, text: "伪造的原文" } }],
      [{ ...proposals[0], id: "client-selected-id" }],
      [{ ...proposals[0], scheduledTaskId: "forged-task" }],
      [{ ...proposals[0], timeEvidence: { start: 0, end: 65536, text: "wrong" } }]
    ]) {
      expect(() => service.mutate("account-a", { kind: "confirm", input: capture, candidates }, [])).toThrow();
    }
    expect(service.load("account-a")).toEqual(before);
  });

  it("saves editable pending candidates without inventing a date or replacing their source evidence", () => {
    const { storage, values } = makeStorage();
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");
    const state = service.mutate("account-a", { kind: "confirm", input: input("周五交报告，具体时间待确认") }, []);
    const record = state.records[0]!;
    const candidate = inboxRecordCandidates(record)[0]!;
    const action = { kind: "candidate-edit", id: record.id, candidateId: candidate.id, expectedAccountId: "account-a", expectedRevision: state.revision,
      title: "人工确认的报告标题", courseName: "物理实验", type: "deadline", startAt: null, endAt: null };
    const saved = service.mutate("account-a", action, []);
    expect(saved.records[0]).toMatchObject({ processed: false, scheduledTaskId: null, candidates: [{
      title: "人工确认的报告标题", courseName: "物理实验", startAt: null, endAt: null, scheduledTaskId: null, evidence: candidate.evidence
    }] });
    const createTask = vi.fn();
    const adoption = { id: action.id, candidateId: action.candidateId, expectedAccountId: action.expectedAccountId,
      expectedRevision: action.expectedRevision, title: action.title, courseName: action.courseName, type: action.type, startAt: null, endAt: null };
    expect(() => service.adoptCandidate("account-a", adoption, createTask)).toThrow("请先确认开始和结束时间");
    expect(createTask).not.toHaveBeenCalled();
    expect(() => service.mutate("account-b", { ...action, expectedRevision: saved.revision }, [])).toThrow("ACCOUNT_CHANGED");
    expect(() => service.mutate("account-a", action, [])).toThrow("STALE_DATA");
    expect(JSON.stringify(values.get("account-a:outbox"))).not.toContain("周五交报告");
    expect(JSON.stringify(values.get("account-a:inbox"))).not.toContain("周五交报告");
  });

  it("keeps preview pure and distinguishes one explicit ISO time from ambiguous evidence", () => {
    const { storage, values } = makeStorage();
    const transact = vi.spyOn(storage, "transaction");
    const save = vi.spyOn(storage, "saveHubLocalState");
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");

    expect(service.preview(input())).toMatchObject({
      proposedDueAt: "2026-10-20T18:00:00+08:00",
      evidence: "2026-10-20T18:00:00+08:00",
      sourceRef: "https://example.edu/course/physics"
    });
    expect(service.preview(input("周三截止，或 2026-10-20T18:00:00Z，也可能 2026-10-21T18:00:00Z")))
      .toMatchObject({ proposedDueAt: null, evidence: null, warnings: [expect.stringContaining("歧义")] });
    expect(service.preview(input("明天下午交"))).toMatchObject({ proposedDueAt: null, evidence: null });
    expect(transact).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(values.size).toBe(0);
  });

  it("persists only after explicit confirmation, protects the payload, and isolates accounts", () => {
    const { storage, values } = makeStorage();
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");
    expect(service.load("account-a").records).toEqual([]);
    const state = service.mutate("account-a", { kind: "confirm", input: input("原文中含敏感正文") }, []);

    expect(state.revision).toBe(1);
    const envelope = values.get("account-a:inbox") as { protectedPayload: string };
    expect(envelope.protectedPayload).not.toContain("原文中含敏感正文");
    expect(JSON.parse(codec().decode(envelope.protectedPayload))).toMatchObject({
      accountId: "account-a", records: [{ text: "原文中含敏感正文", processed: false }]
    });
    expect(service.load("account-b")).toMatchObject({ accountId: "account-b", records: [], revision: 0 });
    const accountBSnapshot = service.load("account-b");
    accountBSnapshot.records.push(state.records[0]!);
    expect(service.load("account-b").records).toEqual([]);
    expect(() => service.mutate("account-b", { kind: "process", id: state.records[0]!.id, processed: true }, []))
      .toThrow(/unknown Inbox record/);
    expect(service.load("account-a").records[0]?.processed).toBe(false);
  });

  it("validates persisted account identity and refuses credential-bearing or non-HTTPS references", () => {
    const { storage, values } = makeStorage();
    const service = createInboxService(storage, codec());
    values.set("account-a:inbox", { protectedPayload: codec().encode(JSON.stringify({
      version: 1, accountId: "account-b", revision: 0, records: [], workspaces: []
    })) });
    expect(() => service.load("account-a")).toThrow(/account mismatch/);
    expect(() => service.preview({ ...input(), sourceRef: "http://example.edu/" })).toThrow(/HTTPS/);
    expect(() => service.preview({ ...input(), sourceRef: "https://user:pass@example.edu/" })).toThrow(/HTTPS/);
  });

  it("uses the same source-reference policy for preview and direct confirmation", () => {
    const { storage } = makeStorage();
    const service = createInboxService(storage, codec());
    const preview = service.preview(input());
    const state = service.mutate("account-a", { kind: "confirm", input: input() }, []);
    expect(state.records[0]?.sourceRef).toBe(preview.sourceRef);
    for (const sourceRef of ["http://example.edu/", "https://user:pass@example.edu/"]) {
      expect(() => service.mutate("account-a", { kind: "confirm", input: { ...input(), sourceRef } }, [])).toThrow(/HTTPS/);
    }
    expect(service.load("account-a").records).toHaveLength(1);
  });

  it("processes, links, and organizes records while enforcing known item and workspace scope", () => {
    const { storage } = makeStorage();
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");
    let state = service.mutate("account-a", { kind: "confirm", input: input() }, []);
    const recordId = state.records[0]!.id;
    state = service.mutate("account-a", { kind: "workspace", name: "物理实验", workspaceKind: "course" }, []);
    const workspaceId = state.workspaces[0]!.id;
    state = service.mutate("account-a", { kind: "assign", id: recordId, workspaceId, linkedItemId: "hub-item-a" }, ["hub-item-a"]);
    expect(state.records[0]).toMatchObject({ workspaceId, linkedItemId: "hub-item-a" });
    state = service.mutate("account-a", { kind: "workspace-items", workspaceId, itemIds: ["hub-item-a", "hub-item-a"] }, ["hub-item-a"]);
    expect(state.workspaces[0]?.itemIds).toEqual(["hub-item-a"]);
    state = service.mutate("account-a", { kind: "process", id: recordId, processed: true }, ["hub-item-a"]);
    expect(state.records[0]?.processed).toBe(true);
    expect(state.revision).toBe(5);
    expect(() => service.mutate("account-a", { kind: "assign", id: recordId, workspaceId, linkedItemId: "other-account-item" }, ["hub-item-a"]))
      .toThrow(/unknown item/);
    expect(() => service.mutate("account-a", { kind: "workspace-items", workspaceId: "unknown-workspace", itemIds: [] }, ["hub-item-a"]))
      .toThrow(/unknown workspace\/item/);
  });

  it("renames and removes only the selected workspace, retaining records and their task links", () => {
    const { storage } = makeStorage();
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");
    let state = service.mutate("account-a", { kind: "confirm", input: input() }, []);
    const recordId = state.records[0]!.id;
    state = service.mutate("account-a", { kind: "workspace", name: "课程旧名", workspaceKind: "course" }, []);
    const workspaceId = state.workspaces[0]!.id;
    state = service.mutate("account-a", { kind: "assign", id: recordId, workspaceId, linkedItemId: "hub-item" }, ["hub-item"]);
    state = service.markScheduled("account-a", recordId, state.revision, "existing-schedule");
    state = service.mutate("account-a", { kind: "workspace-rename", expectedAccountId: "account-a", workspaceId, name: "课程新名", expectedRevision: state.revision }, ["hub-item"]);
    expect(state.workspaces[0]?.name).toBe("课程新名");
    const before = service.load("account-a");
    expect(() => service.mutate("account-a", { kind: "workspace-delete", expectedAccountId: "account-a", workspaceId, expectedRevision: state.revision - 1 }, ["hub-item"])).toThrow("STALE_DATA");
    expect(service.load("account-a")).toEqual(before);
    state = service.mutate("account-a", { kind: "workspace-delete", expectedAccountId: "account-a", workspaceId, expectedRevision: state.revision }, ["hub-item"]);
    expect(state.workspaces).toEqual([]);
    expect(state.records).toHaveLength(1);
    expect(state.records[0]).toMatchObject({ workspaceId: null, linkedItemId: "hub-item", scheduledTaskId: "existing-schedule", text: input().text });
  });

  it("cleans processed records only in the confirmed scope and rejects an outdated preview", () => {
    const { storage } = makeStorage();
    const service = createInboxService(storage, codec(), () => "2026-10-14T00:00:00.000Z");
    let state = service.mutate("account-a", { kind: "workspace", name: "项目", workspaceKind: "project" }, []);
    const workspaceId = state.workspaces[0]!.id;
    for (const title of ["待清理", "未处理", "其他分组"]) state = service.mutate("account-a", { kind: "confirm", input: { ...input(), title } }, []);
    const [processed, pending, other] = state.records;
    for (const record of [processed!, pending!]) state = service.mutate("account-a", { kind: "assign", id: record.id, workspaceId, linkedItemId: null }, []);
    for (const record of [processed!, other!]) state = service.mutate("account-a", { kind: "process", id: record.id, processed: true }, []);
    const previewRevision = state.revision;
    expect(() => service.mutate("account-a", { kind: "cleanup-processed", workspaceId: null, expectedRevision: state.revision, expectedAccountId: "account-b" }, [])).toThrow("ACCOUNT_CHANGED");
    expect(service.load("account-a").records).toHaveLength(3);
    state = service.mutate("account-a", { kind: "confirm", input: { ...input(), title: "预览后新增" } }, []);
    expect(() => service.mutate("account-a", { kind: "cleanup-processed", expectedAccountId: "account-a", workspaceId, expectedRevision: previewRevision }, [])).toThrow("STALE_DATA");
    expect(service.load("account-a").records).toHaveLength(4);
    state = service.mutate("account-a", { kind: "cleanup-processed", expectedAccountId: "account-a", workspaceId, expectedRevision: state.revision }, []);
    expect(state.records.map(record => record.title)).toEqual(["未处理", "其他分组", "预览后新增"]);
    expect(state.workspaces).toHaveLength(1);
    expect(service.load("account-b").records).toEqual([]);
    state = service.mutate("account-a", { kind: "cleanup-processed", expectedAccountId: "account-a", workspaceId: null, expectedRevision: state.revision }, []);
    expect(state.records.map(record => record.title)).toEqual(["未处理", "预览后新增"]);
  });
});
