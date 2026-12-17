import { TRPCError } from "@trpc/server";

const admissionConflict = () =>
  new TRPCError({
    code: "CONFLICT",
    message:
      "Another identity/payment operation is running. No records have been changed; please try again shortly.",
  });

export type GoCardlessIdentityAdmission = {
  run<T>(work: () => Promise<T>): Promise<T>;
};

/**
 * Admit only one identity operation before shared-pool checkout in this process.
 * This is admission control, not an ownership lock: admitted work must still take
 * jlt-gc-email-links on its database session for cross-process exclusion.
 * Factory options allow isolated, deterministic tests without resetting or
 * bypassing the production gate.
 */
export function createGoCardlessIdentityAdmission(
  options: {
    queueCapacity?: number;
    waitingDeadlineMs?: number;
  } = {}
): GoCardlessIdentityAdmission {
  const queueCapacity = options.queueCapacity ?? 32;
  const waitingDeadlineMs = options.waitingDeadlineMs ?? 10_000;
  if (
    !Number.isSafeInteger(queueCapacity) ||
    queueCapacity < 0 ||
    !Number.isSafeInteger(waitingDeadlineMs) ||
    waitingDeadlineMs < 0
  ) {
    throw new Error("Invalid identity admission limits");
  }
  type Waiter = {
    resolve: (release: () => void) => void;
    reject: (error: TRPCError) => void;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
  };
  const queue: Waiter[] = [];
  let occupied = false;

  function releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      let next: Waiter | undefined;
      while ((next = queue.shift())) {
        clearTimeout(next.timer);
        if (Date.now() >= next.expiresAt) {
          next.reject(admissionConflict());
          continue;
        }
        next.resolve(releaseOnce());
        return;
      }
      occupied = false;
    };
  }

  function enter(): Promise<() => void> {
    if (!occupied) {
      occupied = true;
      return Promise.resolve(releaseOnce());
    }
    if (queue.length >= queueCapacity)
      return Promise.reject(admissionConflict());
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        expiresAt: Date.now() + waitingDeadlineMs,
        timer: setTimeout(() => {
          const index = queue.indexOf(waiter);
          if (index === -1) return;
          queue.splice(index, 1);
          clearTimeout(waiter.timer);
          waiter.reject(admissionConflict());
        }, waitingDeadlineMs),
      };
      queue.push(waiter);
    });
  }

  return {
    async run<T>(work: () => Promise<T>): Promise<T> {
      const release = await enter();
      try {
        return await work();
      } finally {
        release();
      }
    },
  };
}

// Staff linking, enrichment and merge must share this single production gate.
export const goCardlessIdentityAdmission = createGoCardlessIdentityAdmission();
