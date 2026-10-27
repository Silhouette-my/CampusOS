import { registerTrustedIpcHandler } from "./trustedIpc";
import type { createTodoHubController } from "./hubTodoHub";

export const registerTodoHubHandlers = (controller: ReturnType<typeof createTodoHubController>): void => {
  registerTrustedIpcHandler("campusos:todohub:load", () => controller.load());
  registerTrustedIpcHandler("campusos:todohub:configure", (input: Parameters<typeof controller.configure>[0]) => controller.configure(input));
  registerTrustedIpcHandler("campusos:todohub:preview", (input: Parameters<typeof controller.preview>[0]) => controller.preview(input));
  registerTrustedIpcHandler("campusos:todohub:import-selected", (input: Parameters<typeof controller.importSelected>[0]) => controller.importSelected(input));
  registerTrustedIpcHandler("campusos:todohub:disconnect", (input: Parameters<typeof controller.disconnect>[0]) => controller.disconnect(input));
};
