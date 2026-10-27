import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface OverflowMenuItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /** 在此项之前画一条分隔线。 */
  separated?: boolean;
  onSelect: () => void;
}

export interface OverflowMenuProps {
  items: ReadonlyArray<OverflowMenuItem>;
  label?: string;
  disabled?: boolean;
  className?: string;
}

/**
 * 页头“更多”菜单：收纳导出、设置这类低频操作，让页头只留一个主按钮和一个次按钮。
 * 点击打开，Esc、点击外部或选中一项后关闭；上下方向键在菜单项间移动。
 */
export const OverflowMenu = ({ items, label = "更多", disabled, className }: OverflowMenuProps): JSX.Element => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    rootRef.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const moveFocus = (step: number): void => {
    const entries = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)") ?? []);
    if (entries.length === 0) return;
    const index = entries.indexOf(document.activeElement as HTMLButtonElement);
    entries[(index + step + entries.length) % entries.length]?.focus();
  };

  return (
    <div
      ref={rootRef}
      className={cn("overflow-menu", className)}
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
          triggerRef.current?.focus();
        } else if (event.key === "ArrowDown") {
          event.preventDefault();
          moveFocus(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          moveFocus(-1);
        }
      }}
    >
      {/* 原生 button：React 18 下函数组件 Button 不转发 ref，Esc 关闭后要把焦点还给它。 */}
      <button
        ref={triggerRef}
        className={buttonVariants({ variant: "outline", size: "icon-sm" })}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreHorizontal aria-hidden="true" />
      </button>
      {open ? (
        <div id={menuId} className="overflow-menu-list" role="menu" aria-label={label}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className={item.separated ? "overflow-menu-item is-separated" : "overflow-menu-item"}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
