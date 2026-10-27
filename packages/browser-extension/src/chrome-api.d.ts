interface CampusChromeTab {
  id?: number;
  url?: string;
}
interface CampusChromeMessageSender {
  id?: string;
  url?: string;
}
interface CampusChromeRuntime {
  readonly id: string;
  sendMessage(message: unknown): Promise<unknown>;
  sendNativeMessage(hostName: string, message: unknown): Promise<unknown>;
  onMessage: { addListener(listener: (message: unknown, sender: CampusChromeMessageSender, sendResponse: (response: unknown) => void) => boolean | void): void };
}
interface CampusChromeTabs {
  query(query: { active: true; currentWindow: true }): Promise<CampusChromeTab[]>;
  get(tabId: number): Promise<CampusChromeTab>;
}
interface CampusChromePermissions {
  request(details: { origins: string[] }): Promise<boolean>;
  remove(details: { origins: string[] }): Promise<boolean>;
  contains(details: { origins: string[] }): Promise<boolean>;
}
interface CampusChromeStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
interface CampusChromeScripting {
  executeScript<T>(details: {
    target: { tabId: number; frameIds: number[] };
    func: () => T;
  }): Promise<Array<{ frameId: number; result?: T }>>;
}
interface CampusChromeAction {
  setBadgeText(details: { text: string }): Promise<void>;
}
declare const chrome: {
  runtime: CampusChromeRuntime;
  tabs: CampusChromeTabs;
  permissions: CampusChromePermissions;
  storage: { local: CampusChromeStorageArea };
  scripting: CampusChromeScripting;
  action: CampusChromeAction;
};
