import { useRef, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 统一页头：标题、学期/周次等元信息、页面操作在同一行，页面级 tab 贴在下方。
 * 官方模块与 Core 页面都用它，避免每页各写一套标题与切换控件。
 */
export interface PageHeaderProps {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  tabs?: ReactNode;
  className?: string;
}

export const PageHeader = ({ title, meta, actions, tabs, className }: PageHeaderProps): JSX.Element => (
  <header className={cn("page-header", tabs ? "has-tabs" : undefined, className)}>
    <div className="page-header-row">
      <h1>{title}</h1>
      {meta ? <div className="page-header-meta">{meta}</div> : null}
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </div>
    {tabs}
  </header>
);

export interface PageTabItem<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
}

export interface PageTabsProps<T extends string> {
  items: ReadonlyArray<PageTabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
}

/** 页面级下划线 tab；左右方向键、Home/End 在 tab 间移动并切换。 */
export const PageTabs = <T extends string>({
  items,
  value,
  onChange,
  label,
  className
}: PageTabsProps<T>): JSX.Element => {
  const listRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const index = items.findIndex((item) => item.id === value);
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    const target = items[next];
    if (!target) return;
    onChange(target.id);
    listRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
  };

  return (
    <div ref={listRef} className={cn("page-tabs", className)} role="tablist" aria-label={label} onKeyDown={handleKeyDown}>
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={selected ? "page-tab is-active" : "page-tab"}
            onClick={() => onChange(item.id)}
          >
            {item.label}
            {item.count ? <span className="page-tab-count">{item.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
};
