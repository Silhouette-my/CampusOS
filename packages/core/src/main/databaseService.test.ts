import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseService } from "./databaseService";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    )
  );
});

describe("database service", () => {
  it("deletes a feed source with its item details without touching another source", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-feed-delete-"));
    temporaryDirectories.push(root);
    const database = createDatabaseService({ databasePath: join(root, "test.sqlite") });
    try {
      for (const id of ["removed", "retained"]) {
        const now = "2026-10-23T00:00:00Z";
        database.saveCampusFeedSource(id, { id }, now);
        database.upsertCampusFeedItem({ id, sourceId: id, url: `https://synthetic.example/${id}`, title: id, summary: null, publishedAt: null, contentHash: id, fetchedAt: now });
        database.saveCampusFeedDetail(id, { contentHash: id }, now);
        database.saveCampusFeedRefreshState(id, now);
      }
      database.deleteCampusFeedSource("removed");
      expect(database.findCampusFeedItem("removed")).toBeNull();
      expect(database.loadCampusFeedDetail("removed")).toBeNull();
      expect(database.loadCampusFeedRefreshState("removed")).toBeNull();
      expect(database.listCampusFeedSources()).toHaveLength(1);
      expect(database.loadCampusFeedDetail("retained")).toEqual({ contentHash: "retained" });
      expect(database.findCampusFeedItem("retained")).not.toBeNull();
    } finally { database.close(); }
  });

  it("adds an account-isolated hub journal to v15 without replacing legacy tasks or capabilities", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-hub-migration-"));
    temporaryDirectories.push(root);
    const databasePath = join(root, "campusos.sqlite");
    const before = createDatabaseService({ databasePath });
    before.saveLocalTasks([{ id: "local-task" }], "2026-10-14T00:00:00Z");
    before.upsertCapabilityRecord("learning.assignments@1", "learning", "account-a", { assignments: [] });
    before.close();
    const legacy = new Database(databasePath);
    legacy.exec("DROP TABLE hub_journals; DELETE FROM schema_migrations WHERE version = 16;");
    legacy.close();
    const database = createDatabaseService({ databasePath });
    expect(database.schemaVersion).toBe(17);
    expect(database.loadLocalTasks()?.tasks).toEqual([{ id: "local-task" }]);
    expect(database.readCapabilityRecords("learning.assignments@1")).toHaveLength(1);
    database.saveHubJournal("account-a", { workState: "done" }, "2026-10-14T00:00:00Z");
    expect(database.loadHubJournal("account-b")).toBeNull();
    database.saveHubJournal("account-b", { workState: "in_progress" }, "2026-10-14T00:00:00Z");
    database.close();
    const reopened = createDatabaseService({ databasePath });
    try {
      expect(reopened.loadHubJournal("account-a")).toEqual({ workState: "done" });
      expect(reopened.loadHubJournal("account-b")).toEqual({ workState: "in_progress" });
    } finally { reopened.close(); }
  });
  it.each([10, 14])("upgrades v%s without losing collaboration preferences or upstream notifications", async (version) => {
    const root = await mkdtemp(join(tmpdir(), "campusos-merge-migration-"));
    temporaryDirectories.push(root);
    const databasePath = join(root, "campusos.sqlite");
    const initial = createDatabaseService({ databasePath });
    initial.saveCampusFeedPreferences({ onboarding: "completed" }, "2026-09-06T00:00:00Z");
    initial.saveCampusFeedDetail("fixture", { contentHash: "original" }, "2026-09-06T00:00:00Z");
    initial.close();
    const old = new Database(databasePath);
    old.exec("DROP TABLE hub_journals; DROP TABLE hub_local_state;");
    old.prepare("DELETE FROM schema_migrations WHERE version > ?").run(version);
    if (version === 10) {
      old.exec(`DROP TABLE campus_feed_refresh_state; DROP TABLE desktop_calendar_state;
        DROP TABLE notifications; DROP TABLE notification_storage_meta;
        DROP TABLE campus_feed_notification_settings; CREATE TABLE planner_schedules (value TEXT);`);
    } else {
      old.prepare("INSERT INTO notifications VALUES (?, ?)").run("fixture", JSON.stringify({ id: "fixture", status: "unread" }));
      old.exec("DROP TABLE campus_feed_preferences; DROP TABLE campus_feed_details;");
    }
    old.close();
    const migrated = createDatabaseService({ databasePath });
    try {
      expect(migrated.schemaVersion).toBe(17);
      if (version === 10) {
        expect(migrated.loadCampusFeedPreferences()).toEqual({ onboarding: "completed" });
        expect(migrated.loadCampusFeedDetail("fixture")).toEqual({ contentHash: "original" });
        expect(migrated.loadNotifications()).toEqual([]);
      } else {
        expect(migrated.loadNotifications()).toEqual([{ id: "fixture", status: "unread" }]);
        expect(migrated.loadCampusFeedPreferences()).toBeNull();
      }
    } finally { migrated.close(); }
  });
  it("treats a summary-only feed edit as a visible update", async () => {
    const storageRoot = await mkdtemp(join(tmpdir(), "campusos-feed-summary-test-"));
    temporaryDirectories.push(storageRoot);
    const database = createDatabaseService({ databasePath: join(storageRoot, "campusos.sqlite") });
    try {
      const item = {
        id: "item-1",
        sourceId: "source-1",
        url: "https://example.test/item-1",
        title: "标题",
        summary: "旧摘要",
        publishedAt: "2026-09-01T00:00:00.000Z",
        contentHash: "same-detail-hash",
        fetchedAt: "2026-09-01T00:00:00.000Z",
        state: "new"
      };
      expect(database.upsertCampusFeedItem(item)).toBe(true);
      database.markCampusFeedItemsRead([item.id]);
      expect(database.upsertCampusFeedItem({ ...item, summary: "新摘要", fetchedAt: "2026-09-01T01:00:00.000Z" })).toBe(true);
      expect(database.findCampusFeedItem(item.id)).toMatchObject({ summary: "新摘要", state: "new" });
    } finally {
      database.close();
    }
  });

  it("migrates a SQLite database and persists workspace and account-isolated capability records", async () => {
    const storageRoot = await mkdtemp(join(tmpdir(), "campusos-database-test-"));
    temporaryDirectories.push(storageRoot);
    const database = createDatabaseService({
      databasePath: join(storageRoot, "campusos.sqlite")
    });

    try {
      expect(database.schemaVersion).toBe(17);
      database.saveWorkspaceSnapshot({
        generatedAt: "2026-07-20T08:00:00.000Z",
        sources: ["fixture"]
      }, "2026-07-20T08:01:00.000Z");
      expect(database.loadWorkspaceSnapshot()).toEqual({
        snapshot: {
          generatedAt: "2026-07-20T08:00:00.000Z",
          sources: ["fixture"]
        },
        savedAt: "2026-07-20T08:01:00.000Z"
      });

      database.upsertCapabilityRecord(
        "calendar.events@1",
        "org.campusos.fixture",
        "account-a",
        { events: [{ id: "a" }] }
      );
      database.upsertCapabilityRecord(
        "calendar.events@1",
        "org.campusos.fixture",
        "account-b",
        { events: [{ id: "b" }] }
      );

      expect(
        database.readCapabilityRecords("calendar.events@1")
      ).toEqual([
        {
          providerId: "org.campusos.fixture",
          accountId: "account-a",
          payload: { events: [{ id: "a" }] }
        },
        {
          providerId: "org.campusos.fixture",
          accountId: "account-b",
          payload: { events: [{ id: "b" }] }
        }
      ]);
      database.saveDownloadQueue(
        [{ id: "download-a", status: "paused" }],
        "2026-07-20T08:02:00.000Z"
      );
      expect(database.loadDownloadQueue()).toEqual({
        queue: [{ id: "download-a", status: "paused" }],
        savedAt: "2026-07-20T08:02:00.000Z"
      });
      database.saveLocalTasks(
        [{ id: "task-a", status: "running" }],
        "2026-07-20T08:03:00.000Z"
      );
      expect(database.loadLocalTasks()).toEqual({
        tasks: [{ id: "task-a", status: "running" }],
        savedAt: "2026-07-20T08:03:00.000Z"
      });
      database.saveDesktopCalendarState("settings", { opacity: 0.8 }, "2026-07-20T08:04:00.000Z");
      expect(database.loadDesktopCalendarState("settings")).toEqual({
        value: { opacity: 0.8 },
        savedAt: "2026-07-20T08:04:00.000Z"
      });
      database.saveAcademicGpaStrategy(
        "account-a",
        "first",
        "2026-07-20T08:05:00.000Z"
      );
      expect(database.loadAcademicGpaStrategy("account-a")).toEqual({
        strategy: "first",
        savedAt: "2026-07-20T08:05:00.000Z"
      });
      expect(database.loadAcademicGpaStrategy("account-b")).toBeNull();
      expect(database.loadCampusFeedRefreshState("xgb-pingjiang")).toBeNull();
      database.saveCampusFeedRefreshState("xgb-pingjiang", "2026-07-20T08:06:00.000Z");
      expect(database.loadCampusFeedRefreshState("xgb-pingjiang")).toBe("2026-07-20T08:06:00.000Z");
      database.saveCampusFeedNotificationSettings({ keywords: ["讲座"] }, "2026-07-20T08:07:00.000Z");
      expect(database.loadCampusFeedNotificationSettings()).toEqual({
        settings: { keywords: ["讲座"] },
        savedAt: "2026-07-20T08:07:00.000Z"
      });

      expect(() =>
        database.saveAcademicGpaStrategy("", "first", "2026-07-20T08:05:00.000Z")
      ).toThrow("GPA 策略账户不能为空。");
      expect(() =>
        database.saveAcademicGpaStrategy(
          "account-a",
          "invalid" as "first",
          "2026-07-20T08:05:00.000Z"
        )
      ).toThrow("GPA 策略必须是 best 或 first。");
      expect(() =>
        database.saveAcademicGpaStrategy("account-a", "first", "not-a-date")
      ).toThrow("GPA 策略保存时间无效。");
    } finally {
      database.close();
    }
  });

  it("removes the legacy planner schedule table when migrating an existing v9 database", async () => {
    const storageRoot = await mkdtemp(join(tmpdir(), "campusos-database-v9-test-"));
    temporaryDirectories.push(storageRoot);
    const databasePath = join(storageRoot, "campusos.sqlite");
    const legacyDatabase = new Database(databasePath);
    legacyDatabase.exec(`
      CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
      INSERT INTO schema_migrations (version, applied_at) VALUES
        (1, '2026-01-01T00:00:00.000Z'),
        (2, '2026-01-01T00:00:00.000Z'),
        (3, '2026-01-01T00:00:00.000Z'),
        (5, '2026-01-01T00:00:00.000Z'),
        (6, '2026-01-01T00:00:00.000Z'),
        (7, '2026-01-01T00:00:00.000Z'),
        (8, '2026-01-01T00:00:00.000Z'),
        (9, '2026-01-01T00:00:00.000Z');
      CREATE TABLE planner_schedules (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        schedule_json TEXT NOT NULL,
        saved_at TEXT NOT NULL
      );
      INSERT INTO planner_schedules (singleton, schedule_json, saved_at)
      VALUES (1, '{}', '2026-01-01T00:00:00.000Z');
    `);
    legacyDatabase.close();

    const database = createDatabaseService({ databasePath });
    try {
      expect(database.schemaVersion).toBe(17);
    } finally {
      database.close();
    }

    const migratedDatabase = new Database(databasePath, { readonly: true });
    try {
      const plannerTable = migratedDatabase
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get("planner_schedules");
      expect(plannerTable).toBeUndefined();
      expect(
        migratedDatabase
          .prepare("SELECT 1 AS applied FROM schema_migrations WHERE version = 10")
          .get()
      ).toEqual({ applied: 1 });
      expect(
        migratedDatabase
          .prepare("SELECT 1 AS applied FROM schema_migrations WHERE version = 11")
          .get()
      ).toEqual({ applied: 1 });
    } finally {
      migratedDatabase.close();
    }
  });
});
