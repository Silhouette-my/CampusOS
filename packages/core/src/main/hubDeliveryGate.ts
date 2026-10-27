export type HubDeliveryOperation = (resume: boolean) => Promise<void>;

/** Serializes dispatch and turns the first eligible dispatch after wake into a summary. */
export const createHubDeliveryGate = () => {
  let suspended = false;
  let resumeGeneration = 0;
  let deliveredResumeGeneration = 0;
  let serial: Promise<void> = Promise.resolve();

  const enqueue = (operation: HubDeliveryOperation): Promise<void> => {
    const current = serial.then(async () => {
      if (suspended) return;
      const generation = resumeGeneration;
      const resume = generation > deliveredResumeGeneration;
      await operation(resume);
      if (resume) deliveredResumeGeneration = generation;
    });
    serial = current.catch(() => undefined);
    return current;
  };

  return {
    suspend: () => { suspended = true; },
    resume: (operation: HubDeliveryOperation) => {
      suspended = false;
      resumeGeneration += 1;
      return enqueue(operation);
    },
    deliver: enqueue
  };
};
