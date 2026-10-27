import { useEffect, useMemo, useState } from "react";
import type {
  CampusDownloadRequest,
  CampusDownloadTask,
  CampusMaterialRecord,
  CampusWorkspaceSnapshot,
  PluginComponentProps
} from "@campusos/shared";
import { academicSemesterKeyFromLabel } from "@campusos/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export { manifest } from "./manifest";

type MaterialsSection = "library" | "downloads";

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit"
});

const statusLabel: Record<CampusDownloadTask["status"], string> = {
  queued: "等待下载",
  syncing: "下载中",
  paused: "已暂停",
  failed: "下载失败",
  ready: "已完成"
};

const isDownloadInProgress = (status: CampusDownloadTask["status"]): boolean =>
  status === "queued" || status === "syncing";

interface MaterialCourseGroup {
  key: string;
  name: string;
  materials: CampusMaterialRecord[];
}

interface MaterialSemesterGroup {
  key: string;
  label: string;
  courses: MaterialCourseGroup[];
}

const normalizeSemester = (semester: string): { key: string; label: string } => {
  const normalized = semester
    .trim()
    .replaceAll("–", "-")
    .replaceAll("—", "-")
    .replace(/\s+/g, "");
  const academicYear = /(20\d{2})-(20\d{2})/.exec(normalized);
  const standaloneTerm = normalized.replace(/含(?:小)?短学期|含小学期/g, "");
  const shortTerm = /(?:^|[^含])(?:短学期|短|小学期)/.test(standaloneTerm);
  const season = /秋|冬/.test(normalized)
    ? { number: 1, label: "秋冬学期" }
    : /春|夏/.test(normalized)
      ? { number: 2, label: "春夏学期" }
      : null;
  if (academicYear && shortTerm) {
    return {
      key: `${academicYear[1]}:short`,
      label: `${academicYear[1]}-${academicYear[2]} 短学期`
    };
  }
  if (!academicYear || !season) {
    return { key: normalized, label: semester };
  }
  return {
    key: `${academicYear[1]}:${season.number}`,
    label: `${academicYear[1]}-${academicYear[2]} ${season.label}`
  };
};

export const buildMaterialSemesterGroups = (
  snapshot: CampusWorkspaceSnapshot
): MaterialSemesterGroup[] => {
  const semesters = new Map<
    string,
    { label: string; courses: Map<string, MaterialCourseGroup> }
  >();
  const ensureCourse = (semester: string, courseName: string): MaterialCourseGroup => {
    const normalized = normalizeSemester(semester);
    const semesterGroup = semesters.get(normalized.key) ?? {
      label: normalized.label,
      courses: new Map<string, MaterialCourseGroup>()
    };
    const courseKey = `${normalized.key}:${courseName}`;
    const course = semesterGroup.courses.get(courseKey) ?? {
      key: courseKey,
      name: courseName,
      materials: []
    };
    semesterGroup.courses.set(courseKey, course);
    semesters.set(normalized.key, semesterGroup);
    return course;
  };

  for (const course of snapshot.materialCourses ?? []) {
    ensureCourse(course.semester, course.name);
  }
  for (const material of snapshot.materials) {
    ensureCourse(material.semester, material.courseName).materials.push(material);
  }

  return [...semesters.entries()]
    .map(([key, semester]) => ({
      key,
      label: semester.label,
      courses: [...semester.courses.values()]
        .map((course) => ({
          ...course,
          materials: [...course.materials].sort(
            (left, right) =>
              Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
              left.title.localeCompare(right.title, "zh-CN")
          )
        }))
        .sort((left, right) => left.name.localeCompare(right.name, "zh-CN"))
    }))
    .sort((left, right) => right.key.localeCompare(left.key));
};

const formatFileSize = (size: number | undefined): string => {
  if (size === undefined || !Number.isFinite(size) || size < 0) return "大小未知";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
};

const toDownloadRequest = (material: CampusMaterialRecord): CampusDownloadRequest => ({
  url: material.downloadUrl!,
  fallbackUrl: material.downloadFallbackUrl,
  expectedBytes: material.sizeBytes,
  title: material.title,
  courseName: material.courseName,
  sourceId: material.sourceId,
  semester: material.semester
});

const downloadIdentity = (
  item: Pick<CampusDownloadTask, "title" | "courseName" | "sourceId" | "semester">,
  url: string | undefined
): string => JSON.stringify([item.title, item.courseName, item.sourceId, item.semester, url]);

export const Component = ({
  downloads,
  loading,
  onRefresh,
  snapshot,
  navigationTarget
}: PluginComponentProps): JSX.Element => {
  const [section, setSection] = useState<MaterialsSection>("library");
  const [semesterKey, setSemesterKey] = useState("");
  const [courseKey, setCourseKey] = useState("");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [completionSound, setCompletionSound] = useState(true);
  const [downloadDirectory, setDownloadDirectory] = useState("");

  // 按入队时间倒序；缺少时间或时间相同时保留原队列顺序。
  const orderedDownloads = useMemo(() => {
    const list = snapshot?.downloads ?? [];
    return [...list].sort((a, b) => {
      const ta = a.createdAt ? Date.parse(a.createdAt) : 0;
      const tb = b.createdAt ? Date.parse(b.createdAt) : 0;
      if (ta !== tb) return tb - ta;
      return 0;
    });
  }, [snapshot]);

  const downloadsByIdentity = useMemo(() => {
    const index = new Map<string, CampusDownloadTask>();
    for (const download of snapshot?.downloads ?? []) {
      const key = downloadIdentity(download, download.sourceUrl);
      if (!index.has(key)) index.set(key, download);
    }
    return index;
  }, [snapshot?.downloads]);

  const semesterGroups = useMemo(
    () => (snapshot ? buildMaterialSemesterGroups(snapshot) : []),
    [snapshot]
  );
  const currentSemester = snapshot
    ? (() => {
        const normalized = normalizeSemester(snapshot.term.label);
        return {
          ...normalized,
          key: academicSemesterKeyFromLabel(snapshot.term.label) ?? normalized.key
        };
      })()
    : null;
  const semesterOptions = currentSemester
    ? [
        ...semesterGroups.filter((semester) => semester.key === currentSemester.key),
        ...semesterGroups.filter((semester) => semester.key !== currentSemester.key)
      ]
    : semesterGroups;

  useEffect(() => {
    void downloads?.getPreferences?.().then((preferences) => {
      setCompletionSound(preferences.completionSound);
      setDownloadDirectory(preferences.downloadDirectory);
    }).catch(() => undefined);
  }, [downloads]);
  const selectedSemesterKey = semesterOptions.some(
    (semester) => semester.key === semesterKey
  )
    ? semesterKey
    : currentSemester?.key ?? semesterOptions[0]?.key ?? "";
  const selectedSemester =
    semesterGroups.find((semester) => semester.key === selectedSemesterKey) ?? null;
  const filteredCourses = (selectedSemester?.courses ?? []).filter((course) =>
    course.name.toLowerCase().includes(query.trim().toLowerCase())
  );
  const selectedCourseKey = filteredCourses.some((course) => course.key === courseKey)
    ? courseKey
    : filteredCourses[0]?.key ?? "";
  const selectedCourse =
    filteredCourses.find((course) => course.key === selectedCourseKey) ?? null;
  const courseEmptyTitle = query.trim()
    ? "没有匹配的课程"
    : selectedSemesterKey === currentSemester?.key
      ? "本学期暂无资料"
      : "该学期暂无资料";
  const selectableMaterials =
    selectedCourse?.materials.filter((material) => material.downloadUrl) ?? [];
  const selectedMaterials = selectableMaterials.filter((material) =>
    selectedIds.has(material.id)
  );

  // Jump-to-locate: when the global search navigates to a material, select the
  // semester + course that contains it, then scroll to and flash-highlight it.
  useEffect(() => {
    if (!navigationTarget || navigationTarget.viewId !== "materials" || !navigationTarget.entityId) return;
    const targetId = navigationTarget.entityId;
    for (const semester of semesterGroups) {
      const course = semester.courses.find((candidate) =>
        candidate.materials.some((material) => material.id === targetId)
      );
      if (course) {
        setSemesterKey(semester.key);
        setCourseKey(course.key);
        break;
      }
    }
  }, [navigationTarget, semesterGroups]);

  useEffect(() => {
    if (!navigationTarget || navigationTarget.viewId !== "materials" || !navigationTarget.entityId) return;
    const id = navigationTarget.entityId;
    const raf = requestAnimationFrame(() => {
      const el = document.querySelector(`[data-search-id="${id}"]`);
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("is-search-highlight");
        window.setTimeout(() => el.classList.remove("is-search-highlight"), 1600);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [navigationTarget, selectedCourseKey, semesterKey]);

  const runAction = async (
    id: string,
    action: () => Promise<void>
  ): Promise<void> => {
    setBusyId(id);
    setActionError(null);
    setNotice(null);
    try {
      await action();
      await onRefresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "下载操作失败。");
    } finally {
      setBusyId(null);
    }
  };

  const runFileAction = async (
    id: string,
    action: () => Promise<void>
  ): Promise<void> => {
    setBusyId(id);
    setActionError(null);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "File action failed.");
    } finally {
      setBusyId(null);
    }
  };

  const verifyFile = async (
    download: CampusDownloadTask,
    material?: CampusMaterialRecord
  ): Promise<void> => {
    if (!downloads?.verify) return;
    setBusyId(download.id);
    setActionError(null);
    setNotice(null);
    try {
      const result = await downloads.verify(download.id);
      if (result.status === "verified") setNotice(`“${download.title}”本地文件校验通过。`);
      else if (material?.downloadUrl) {
        await downloads.cancel(download.id);
        await downloads.enqueue(toDownloadRequest(material));
        await onRefresh();
        setNotice(
          result.status === "missing"
            ? `“${download.title}”已不在原保存位置，已重新加入下载队列。`
            : `“${download.title}”大小与下载记录不一致，已重新加入下载队列。`
        );
      } else if (result.status === "missing") {
        setActionError(`“${download.title}”已不在原保存位置，请从课程资料中重新下载。`);
      } else {
        setActionError(`“${download.title}”大小与下载记录不一致，请从课程资料中重新下载。`);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "本地文件校验失败。");
    } finally {
      setBusyId(null);
    }
  };

  const enqueueSelected = async (): Promise<void> => {
    if (!downloads || selectedMaterials.length === 0) return;
    setBusyId("selected");
    setActionError(null);
    setNotice(null);
    const results = await Promise.allSettled(
      selectedMaterials.map((material) =>
        downloads.enqueue(toDownloadRequest(material))
      )
    );
    const failed = results.filter((result) => result.status === "rejected");
    const succeededIds = selectedMaterials
      .filter((_, index) => results[index]?.status === "fulfilled")
      .map((material) => material.id);
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const id of succeededIds) next.delete(id);
      return next;
    });
    if (failed.length > 0) {
      const firstFailure = failed[0];
      setActionError(
        firstFailure?.status === "rejected" && firstFailure.reason instanceof Error
          ? `${failed.length} 个文件入队失败：${firstFailure.reason.message}`
          : `${failed.length} 个文件入队失败。`
      );
    } else {
      setNotice(`${succeededIds.length} 个文件已加入下载队列`);
    }
    try {
      await onRefresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "下载队列刷新失败。");
    } finally {
      setBusyId(null);
    }
  };

  const changeDownloadDirectory = async (): Promise<void> => {
    if (!downloads?.chooseDownloadDirectory) return;
    setBusyId("download-directory");
    setActionError(null);
    setNotice(null);
    try {
      const preferences = await downloads.chooseDownloadDirectory();
      if (preferences) {
        setDownloadDirectory(preferences.downloadDirectory);
        setCompletionSound(preferences.completionSound);
        setNotice("下载文件夹已更新，之后新加入的课件会保存到新位置。");
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "下载文件夹设置失败。");
    } finally {
      setBusyId(null);
    }
  };

  if (!snapshot) {
    const reading = loading || busyId === "reload";
    return (
      <section className="page-shell materials-page">
        <header className="page-heading">
          <div>
            <h1>资料</h1>
            <p role="status">{reading ? "正在读取课程资料与下载队列" : "资料暂时不可用"}</p>
          </div>
        </header>
        {!reading ? <div className="quiet-empty-state">
          <p>请重试读取课程资料与下载队列。</p>
          <Button onClick={() => {
            setBusyId("reload");
            setActionError(null);
            void onRefresh().catch((error) => setActionError(error instanceof Error ? error.message : "资料读取失败，请稍后重试。")).finally(() => setBusyId(null));
          }}>重试读取</Button>
        </div> : null}
        {actionError ? <p className="error-copy" role="alert">{actionError}</p> : null}
      </section>
    );
  }

  return (
    <section className="page-shell materials-page">
      <header className="page-heading materials-heading">
        <div>
          <h1>资料</h1>
        </div>
        <nav className="module-tabs" aria-label="资料视图">
          <button
            type="button"
            className={section === "library" ? "is-active" : undefined}
            aria-pressed={section === "library"}
            onClick={() => setSection("library")}
          >
            课程资料
          </button>
          <button
            type="button"
            className={section === "downloads" ? "is-active" : undefined}
            aria-pressed={section === "downloads"}
            onClick={() => setSection("downloads")}
          >
            下载队列
            {snapshot.downloads.length > 0 ? ` ${snapshot.downloads.length}` : ""}
          </button>
        </nav>
      </header>

      {actionError ? (
        <p className="workspace-error-banner" role="alert">
          {actionError}
        </p>
      ) : null}
      {notice ? (
        <p className="schedule-notice" role="status">
          {notice}
        </p>
      ) : null}

      {section === "library" ? (
        semesterGroups.length === 0 ? (
          <div className="quiet-empty-state">同步完成后，本学期课程资料会显示在这里。</div>
        ) : (
          <div className="materials-browser">
            <aside className="materials-course-pane" aria-label="课程目录">
              <div className="materials-course-tools">
                {semesterOptions.length > 1 || currentSemester ? (
                  <label>
                    <span>学期</span>
                    <select
                      aria-label="资料学期"
                      value={selectedSemesterKey}
                      onChange={(event) => {
                        setSemesterKey(event.target.value);
                        setCourseKey("");
                      }}
                    >
                      {semesterOptions.map((semester) => (
                        <option key={semester.key} value={semester.key}>
                          {semester.label}
                        </option>
                      ))}
                      {currentSemester && !semesterGroups.some((semester) => semester.key === currentSemester.key) ? (
                        <option value={currentSemester.key}>{currentSemester.label} · 暂无资料</option>
                      ) : null}
                    </select>
                  </label>
                ) : null}
                <Input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索课程"
                  aria-label="搜索资料课程"
                />
              </div>
              <div className="materials-course-list">
                {filteredCourses.map((course) => (
                  <button
                    key={course.key}
                    type="button"
                    className={
                      course.key === selectedCourseKey
                        ? "materials-course-option is-active"
                        : "materials-course-option"
                    }
                    onClick={() => setCourseKey(course.key)}
                  >
                    <strong>{course.name}</strong>
                    <span>{course.materials.length} 个文件</span>
                  </button>
                ))}
              </div>
            </aside>

            <section className="materials-file-pane" aria-label="资料文件">
              <header className="materials-file-heading">
                <div>
                  <h2>{selectedCourse?.name ?? courseEmptyTitle}</h2>
                </div>
                {selectableMaterials.length > 0 ? (
                  <div className="materials-selection-actions">
                    <label>
                      <input
                        type="checkbox"
                        aria-label="选择当前课程全部资料"
                        checked={
                          selectableMaterials.length > 0 &&
                          selectableMaterials.every((material) =>
                            selectedIds.has(material.id)
                          )
                        }
                        onChange={(event) => {
                          setSelectedIds((current) => {
                            const next = new Set(current);
                            for (const material of selectableMaterials) {
                              if (event.target.checked) next.add(material.id);
                              else next.delete(material.id);
                            }
                            return next;
                          });
                        }}
                      />
                      全选
                    </label>
                    <Button
                      type="button"
                      disabled={
                        !downloads ||
                        selectedMaterials.length === 0 ||
                        busyId === "selected"
                      }
                      onClick={() => void enqueueSelected()}
                    >
                      {busyId === "selected"
                        ? "正在入队"
                        : `下载选中${selectedMaterials.length > 0 ? ` ${selectedMaterials.length}` : ""}`}
                    </Button>
                  </div>
                ) : null}
              </header>

              {selectedCourse && selectedCourse.materials.length > 0 ? (
                <ul className="materials-file-list">
                  {selectedCourse.materials.map((material) => {
                    const download = downloadsByIdentity.get(downloadIdentity(material, material.downloadUrl));
                    return (
                      <li key={material.id} data-search-id={material.id} className="materials-file-row">
                        <input
                          type="checkbox"
                          aria-label={`选择${material.title}`}
                          disabled={!material.downloadUrl}
                          checked={selectedIds.has(material.id)}
                          onChange={(event) => {
                            setSelectedIds((current) => {
                              const next = new Set(current);
                              if (event.target.checked) next.add(material.id);
                              else next.delete(material.id);
                              return next;
                            });
                          }}
                        />
                        <div className="materials-file-copy">
                          <strong>{material.title}</strong>
                          <span>
                            {formatFileSize(material.sizeBytes)} · {" "}
                            {dateTimeFormatter.format(new Date(material.updatedAt))}
                          </span>
                          {download ? (
                            <span className={`materials-local-state is-${download.status}`}>
                              {statusLabel[download.status]}
                              {download.status === "syncing" || download.status === "paused"
                                ? ` · ${download.progress}%`
                                : ""}
                            </span>
                          ) : null}
                        </div>
                        {material.downloadUrl && downloads ? (
                          <Button
                            variant="ghost"
                            type="button"
                            disabled={busyId === material.id || busyId === download?.id}
                            onClick={() =>
                              void (download?.status === "ready" && downloads.verify
                                ? verifyFile(download, material)
                                : runAction(material.id, () => downloads.enqueue(toDownloadRequest(material))))
                            }
                          >
                            {busyId === material.id
                              ? "处理中"
                              : download?.status === "ready"
                                ? "校验文件"
                                : "下载"}
                          </Button>
                        ) : (
                          <span className="meta-line">不可下载</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="quiet-empty-state">
                  {selectedCourse
                    ? "这门课程暂时没有资料。"
                    : query.trim()
                      ? "试试更短的关键词。"
                      : "可切换学期查看其他课程资料。"}
                </div>
              )}
            </section>
          </div>
        )
      ) : (
        <section className="materials-downloads" aria-label="下载队列">
          <header className="section-heading">
            <h2>下载队列</h2>
            <div className="section-heading-actions">
              <span className="download-in-progress-count">
                {snapshot.downloads.filter((item) => isDownloadInProgress(item.status)).length} 个进行中
              </span>
              {downloads && snapshot.downloads.length > 0 ? (
                <Button
                  variant="ghost"
                  type="button"
                  size="sm"
                  disabled={busyId === "clear-all"}
                  onClick={() => {
                    const hasActiveDownloads = snapshot.downloads.some(
                      (item) => isDownloadInProgress(item.status)
                    );
                    if (
                      hasActiveDownloads &&
                      !window.confirm(
                        "清空下载队列会取消正在进行的下载，并删除未完成的临时文件。已下载文件会保留。确定继续吗？"
                      )
                    ) {
                      return;
                    }
                    setBusyId("clear-all");
                    setActionError(null);
                    setNotice(null);
                    void downloads
                      .clearAll()
                      .then((count) => {
                        if (count > 0) setNotice(`已清空 ${count} 条下载任务。`);
                        else setNotice("下载队列已经为空。");
                      })
                      .catch((error: unknown) => {
                        setActionError(error instanceof Error ? error.message : "清空下载记录失败。");
                      })
                      .finally(() => {
                        setBusyId(null);
                        void onRefresh();
                      });
                  }}
                >
                  清空记录
                </Button>
              ) : null}
              {downloads?.clearHistory && snapshot.downloads.some((item) => item.status === "ready" || item.status === "failed") ? (
                <Button variant="ghost" type="button" onClick={() => void runFileAction("clear-history", async () => {
                  const count = await downloads.clearHistory!();
                  setNotice(count > 0 ? `已清除 ${count} 条完成或失败记录。` : "没有可清除的记录。");
                  await onRefresh();
                })}>清除历史</Button>
              ) : null}
            </div>
          </header>
          {(downloads?.getPreferences || downloads?.chooseDownloadDirectory) ? (
            <div className="materials-download-settings" aria-label="课件下载设置">
              <div className="materials-download-location">
                <span>课件下载位置</span>
                <strong title={downloadDirectory || undefined}>
                  {downloadDirectory || "正在读取下载文件夹…"}
                </strong>
                <small>更改后只影响新加入的课件，已有文件仍保留在原位置。</small>
              </div>
              <div className="materials-download-settings-actions">
                {downloads?.savePreferences ? <label><input type="checkbox" checked={completionSound} onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setCompletionSound(checked);
                  void downloads.savePreferences!({ completionSound: checked })
                    .then((preferences) => setDownloadDirectory(preferences.downloadDirectory))
                    .catch(() => setActionError("下载提示音设置保存失败。"));
                }} /> 完成时播放提示音</label> : null}
                {downloads?.chooseDownloadDirectory ? (
                  <Button
                    variant="outline"
                    type="button"
                    size="sm"
                    disabled={busyId === "download-directory"}
                    onClick={() => void changeDownloadDirectory()}
                  >
                    {busyId === "download-directory" ? "正在选择" : "更改文件夹"}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {orderedDownloads.length > 0 ? (
            <ul className="materials-download-list">
              {orderedDownloads.map((download) => (
                <li key={download.id} className="materials-download-row">
                  <div className="materials-download-copy">
                    <strong>{download.title}</strong>
                    <span>{download.courseName} · {download.targetPath}</span>
                    {download.failureMessage ? (
                      <span className="error-copy" role="alert">
                        {download.failureMessage}
                      </span>
                    ) : null}
                  </div>
                  <div className="materials-download-progress">
                    <span>
                      {download.progress}% · {statusLabel[download.status]}
                    </span>
                    <progress max="100" value={download.progress}>
                      {download.progress}%
                    </progress>
                  </div>
                  {downloads && download.status === "ready" ? (
                    <div className="inline-actions">
                      <Button
                        variant="ghost"
                        type="button"
                        disabled={busyId === download.id}
                        onClick={() =>
                          void runFileAction(download.id, () =>
                            downloads.open(download.id)
                          )
                        }
                      >
                        打开
                      </Button>
                      <Button
                        variant="ghost"
                        type="button"
                        disabled={busyId === download.id}
                        onClick={() =>
                          void runFileAction(download.id, () =>
                            downloads.reveal(download.id)
                          )
                        }
                      >
                        在文件夹中显示
                      </Button>
                      {downloads.verify ? <Button
                        variant="ghost"
                        type="button"
                        disabled={busyId === download.id}
                        onClick={() => void verifyFile(download)}
                      >校验本地文件</Button> : null}
                    </div>
                  ) : downloads ? (
                    <div className="inline-actions">
                      {download.status === "paused" || download.status === "failed" ? (
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busyId === download.id}
                          onClick={() =>
                            void runAction(download.id, () =>
                              downloads.resume(download.id)
                            )
                          }
                        >
                          {download.status === "failed" ? "重试" : "继续"}
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          type="button"
                          disabled={busyId === download.id}
                          onClick={() =>
                            void runAction(download.id, () =>
                              downloads.pause(download.id)
                            )
                          }
                        >
                          暂停
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        className="text-destructive"
                        type="button"
                        disabled={busyId === download.id}
                        onClick={() =>
                          void runAction(download.id, () =>
                            downloads.cancel(download.id)
                          )
                        }
                      >
                        取消
                      </Button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <div className="quiet-empty-state">下载队列为空。</div>
          )}
        </section>
      )}
    </section>
  );
};
