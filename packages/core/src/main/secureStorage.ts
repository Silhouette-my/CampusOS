import { safeStorage } from "electron";

/** Linux's basic_text fallback does not protect secrets with an OS keyring. */
export const isSecureStorageAvailable = (): boolean =>
  safeStorage.isEncryptionAvailable() &&
  !(process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text");
