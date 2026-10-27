export type AXApp = "dingtalk" | "wechat" | "qq" | "lark";
export type AXCaptureStatus = { available: boolean; permission: "unknown"; messageListSupport: "unverified" };
export type AXStagedReceipt = { staged: true; id: string; expiresAt: string };
export type HubAxScope = { app: AXApp; conversationTitle: string };
export type AXElementMetadata = { path: string; role: string; attributes: string[] };
export type AXProbeResult = HubAxScope & { coverage: "descriptor-only"; elements: AXElementMetadata[] };
export interface HubAxBridge {
  status: () => Promise<AXCaptureStatus>;
  probeCurrent: (input: HubAxScope & { expectedAccountId: string }) => Promise<AXProbeResult>;
  captureSelection: (input: HubAxScope & { expectedAccountId: string }) => Promise<AXStagedReceipt>;
}
