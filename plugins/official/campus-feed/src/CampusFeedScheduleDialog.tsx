import { useState } from "react";
import { CalendarClock, X } from "lucide-react";
import { toast } from "sonner";
import { extractMeetingNumber, type CampusFeedScheduleCandidate } from "@campusos/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

const formatTime = (value: string): string => new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  hourCycle: "h23", timeZone: "Asia/Shanghai"
}).format(new Date(value));

// datetime-local has no zone. Keep its wall clock in the same explicit zone as
// the preview, rather than interpreting it in the desktop's local time zone.
const toBeijingInput = (timestamp: number): string =>
  new Date(timestamp + 8 * 60 * 60 * 1000).toISOString().slice(0, 19);
const fromBeijingInput = (value: string): number => Date.parse(`${value}+08:00`);

interface Props {
  candidates: CampusFeedScheduleCandidate[];
  importing: boolean;
  onClose: () => void;
  onImport: (candidates: CampusFeedScheduleCandidate[]) => Promise<void>;
}

export const CampusFeedScheduleDialog = ({ candidates, importing, onClose, onImport }: Props): JSX.Element => {
  const [entries, setEntries] = useState(() => candidates.map((candidate, id) => {
    const start = Date.parse(candidate.startAt);
    const end = candidate.endAt ? Date.parse(candidate.endAt) : start;
    return {
      id, candidate,
      defaultDuration: candidate.type === "fixed" && end <= start,
      endInput: toBeijingInput(end > start ? end : start + 60 * 60 * 1000)
    };
  }));
  const invalidEnd = (entry: typeof entries[number]): boolean => entry.candidate.type === "fixed" &&
    !(fromBeijingInput(entry.endInput) > Date.parse(entry.candidate.startAt));
  const canImport = !importing && entries.length > 0 && !entries.some(invalidEnd);

  const confirm = (): void => {
    if (!canImport) return;
    void onImport(entries.map(({ candidate, endInput }) => candidate.type === "fixed"
      ? { ...candidate, endAt: new Date(fromBeijingInput(endInput)).toISOString() }
      : candidate));
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !importing) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarClock className="size-4" aria-hidden="true" />AI 提取的日程</DialogTitle>
          <DialogDescription>核对原文与北京时间，确认后加入「日程」。</DialogDescription>
        </DialogHeader>
        {entries.length === 0 ? (
          <p className="py-6 text-center text-sm leading-6 text-muted-foreground">这条通知里没有识别到明确时间的事件，没有可加入的日程。</p>
        ) : (
          <div className="divide-y divide-border/60">
            {entries.map((entry) => {
              const { id, candidate, defaultDuration, endInput } = entry;
              const meetingNumber = extractMeetingNumber(`${candidate.location ?? ""} ${candidate.note ?? ""} ${candidate.evidence ?? ""}`);
              const endId = `feed-candidate-end-${id}`;
              return (
                <div key={id} className="flex items-start justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium leading-6">{candidate.title}</p>
                      <Badge variant="secondary">{candidate.type === "deadline" ? "截止" : "活动"}</Badge>
                    </div>
                    <p className="mt-1 text-sm leading-6 text-muted-foreground">
                      {candidate.type === "fixed" ? "开始：" : "截止："}{formatTime(candidate.startAt)}
                      {candidate.location ? ` · ${candidate.location}` : ""}
                    </p>
                    {candidate.type === "fixed" && (
                      <div className="mt-3 space-y-2">
                        {defaultDuration && <p className="text-sm leading-6 text-amber-700 dark:text-amber-400">未提取到有效结束时间，已暂填开始后 1 小时，请确认或修改。</p>}
                        <label htmlFor={endId} className="block text-sm font-medium">结束时间（北京时间）</label>
                        <Input id={endId} type="datetime-local" step="1" value={endInput} disabled={importing}
                          aria-label={`${candidate.title}的结束时间（北京时间）`} aria-invalid={invalidEnd(entry)}
                          aria-describedby={invalidEnd(entry) ? `${endId}-error` : undefined}
                          onChange={(event) => setEntries((current) => current.map((item) => item.id === id ? { ...item, endInput: event.target.value } : item))} />
                        {invalidEnd(entry) && <p id={`${endId}-error`} className="text-sm text-destructive">请填写晚于开始时间的结束时间。</p>}
                      </div>
                    )}
                    {candidate.note && <p className="mt-2 text-sm leading-6 text-muted-foreground">{candidate.note}</p>}
                    {meetingNumber && <Button variant="outline" size="sm" className="mt-2" onClick={() => {
                      void navigator.clipboard.writeText(meetingNumber)
                        .then(() => toast.success(`已复制会议号：${meetingNumber}`))
                        .catch(() => toast.error("复制失败，请手动复制会议号。"));
                    }}>复制会议号 ({meetingNumber})</Button>}
                    {candidate.evidence && <blockquote className="mt-3 border-l-2 border-primary pl-3 text-sm leading-6 text-muted-foreground">原文依据：{candidate.evidence}</blockquote>}
                  </div>
                  <Button size="icon" variant="ghost" disabled={importing} aria-label={`移除 ${candidate.title}`} onClick={() => setEntries((current) => current.filter((item) => item.id !== id))}><X className="size-4" aria-hidden="true" /></Button>
                </div>
              );
            })}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={importing} onClick={onClose}>取消</Button>
          <Button onClick={confirm} disabled={!canImport}><CalendarClock className="size-4" aria-hidden="true" />{importing ? "正在加入" : "加入日程"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
