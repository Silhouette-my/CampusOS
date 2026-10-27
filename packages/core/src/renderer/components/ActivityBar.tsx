import type { ActivityItemId } from "@campusos/shared";
import { AppIcon, type AppIconName } from "./AppIcon";
import campusIcon from "../../../../../build/icon.svg";
import { searchHotkeyKey, type SearchHotkey } from "../lib/searchHotkey";

interface ActivityBarProps {
  activeView: ActivityItemId;
  items: Array<{
    id: ActivityItemId;
    label: string;
    icon: AppIconName;
  }>;
  onSelect: (id: ActivityItemId) => void;
  onSearch: () => void;
  searchHotkey?: SearchHotkey;
}

export const ActivityBar = ({
  activeView,
  items,
  onSelect,
  onSearch,
  searchHotkey = "ctrl+f"
}: ActivityBarProps): JSX.Element => {
  const primaryItems = items.filter((item) => item.id !== "settings");
  const settingsItem = items.find((item) => item.id === "settings");

  const renderItem = (item: ActivityBarProps["items"][number]): JSX.Element => (
    <button
      key={item.id}
      className={item.id === activeView ? "nav-item is-active" : "nav-item"}
      aria-label={item.label}
      aria-current={item.id === activeView ? "page" : undefined}
      data-activity-id={item.id}
      type="button"
      onClick={() => onSelect(item.id)}
    >
      <AppIcon name={item.icon} size={19} />
      <span>{item.label}</span>
    </button>
  );

  return (
    <aside className="navigation-rail">
      <div className="brand-lockup" aria-label="CampusOS">
        <img src={campusIcon} width={26} height={26} alt="" />
        <strong>CampusOS</strong>
      </div>

      <button className="search-trigger" type="button" onClick={onSearch}>
        <AppIcon name="search" size={18} />
        <span>搜索</span>
        <kbd>Ctrl {searchHotkeyKey(searchHotkey).toUpperCase()}</kbd>
      </button>

      <nav className="primary-navigation" aria-label="主导航">
        {primaryItems.map(renderItem)}
      </nav>

      {settingsItem ? (
        <nav className="utility-navigation" aria-label="应用设置">
          {renderItem(settingsItem)}
        </nav>
      ) : null}
    </aside>
  );
};
