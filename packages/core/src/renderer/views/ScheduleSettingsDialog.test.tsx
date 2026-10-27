/* @vitest-environment jsdom */

import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultReminderSettingsRecord, type ReminderSettingsRecord } from "@campusos/shared";
import { ScheduleSettingsDialog } from "../../../../../plugins/official/schedule/src/ScheduleSettingsDialog";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const installReminders = (loadSettings: () => Promise<ReminderSettingsRecord>, saveSettings = vi.fn(async () => createDefaultReminderSettingsRecord(null))) => {
  vi.stubGlobal("campusos", { reminders: { loadSettings, saveSettings } });
  return saveSettings;
};

describe("ScheduleSettingsDialog", () => {
  it("blocks saving until the existing settings load and preserves unrelated fields", async () => {
    let resolve!: (value: ReminderSettingsRecord) => void;
    const save = installReminders(() => new Promise((done) => { resolve = done; }));
    render(createElement(ScheduleSettingsDialog, { open: true, onOpenChange: vi.fn() }));
    const button = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(save).not.toHaveBeenCalled();
    await act(async () => resolve({ ...createDefaultReminderSettingsRecord(null), leadMinutes: [7, 90], gradeChangesEnabled: false, courseReminderLeadMinutes: 35 }));
    fireEvent.click(button);
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ leadMinutes: [7, 90], gradeChangesEnabled: false, courseReminderLeadMinutes: 35 })));
  });

  it("shows load failure without enabling destructive default-value saves", async () => {
    const save = installReminders(async () => { throw new Error("读取失败"); });
    render(createElement(ScheduleSettingsDialog, { open: true, onOpenChange: vi.fn() }));
    expect((await screen.findByRole("alert")).textContent).toBe("读取失败");
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("shows save failures and keeps the dialog open for retry", async () => {
    const onOpenChange = vi.fn();
    installReminders(async () => createDefaultReminderSettingsRecord(null), vi.fn(async () => { throw new Error("保存失败"); }));
    render(createElement(ScheduleSettingsDialog, { open: true, onOpenChange }));
    await waitFor(() => expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect((await screen.findByRole("alert")).textContent).toBe("保存失败");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("ignores a prior open session's late load", async () => {
    let resolveOld!: (value: ReminderSettingsRecord) => void;
    const load = vi.fn()
      .mockImplementationOnce(() => new Promise<ReminderSettingsRecord>((done) => { resolveOld = done; }))
      .mockResolvedValueOnce({ ...createDefaultReminderSettingsRecord(null), departurePromptText: "新设置" });
    installReminders(load);
    const props = { open: true, onOpenChange: vi.fn() };
    const view = render(createElement(ScheduleSettingsDialog, props));
    view.rerender(createElement(ScheduleSettingsDialog, { ...props, open: false }));
    view.rerender(createElement(ScheduleSettingsDialog, props));
    await waitFor(() => expect((screen.getByLabelText("自定义行前提示语（通知尾行）") as HTMLInputElement).value).toBe("新设置"));
    await act(async () => resolveOld({ ...createDefaultReminderSettingsRecord(null), departurePromptText: "旧设置" }));
    expect((screen.getByLabelText("自定义行前提示语（通知尾行）") as HTMLInputElement).value).toBe("新设置");
  });

  it("does not auto-close another dialog after the saved dialog unmounts", async () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();
    installReminders(async () => createDefaultReminderSettingsRecord(null));
    const view = render(createElement(ScheduleSettingsDialog, { open: true, onOpenChange }));
    await act(async () => undefined);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "保存" })));
    expect(screen.getByText("已保存设置")).toBeTruthy();
    view.unmount();
    act(() => vi.advanceTimersByTime(500));
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
