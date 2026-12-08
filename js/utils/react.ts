import * as React from "react";

export interface AsyncState<T> {
  data: T;
  isLoading: boolean;
  error: Error | null;
}

export function useAsyncValue<T>(
  factory: () => Promise<T>,
  deps: React.DependencyList,
  initialValue: T,
): AsyncState<T> {
  const [state, setState] = React.useState<AsyncState<T>>({
    data: initialValue,
    isLoading: true,
    error: null,
  });

  React.useEffect(() => {
    let isCancelled = false;

    setState((prev) => ({
      data: prev.data, // Conserve la donnée précédente pour éviter le clignotement
      isLoading: true,
      error: null,
    }));

    factory()
      .then((result) => {
        if (!isCancelled) {
          setState({ data: result, isLoading: false, error: null });
        }
      })
      .catch((err: unknown) => {
        if (!isCancelled) {
          const error = err instanceof Error ? err : new Error(String(err));
          setState((prev) => ({ data: prev.data, isLoading: false, error }));
        }
      });

    return () => {
      isCancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return state;
}

type AnyFn = (...args: any[]) => any;

export interface PendingQueue {
  <Fn extends AnyFn>(fn: Fn, ...args: Parameters<Fn>): void;
  <Obj extends object, K extends keyof Obj>(
    target: Obj,
    method: Obj[K] extends AnyFn ? K : never,
    ...args: Obj[K] extends AnyFn ? Parameters<Obj[K]> : never
  ): void;
  clear: () => void;
}

export function usePendingQueue(waiting: boolean): [PendingQueue] {
  const waitingRef = React.useRef(waiting);
  waitingRef.current = waiting;

  const queueRef = React.useRef<Array<() => void>>([]);

  // Flush queued callbacks in FIFO order as soon as `waiting` becomes false
  React.useEffect(() => {
    if (!waiting && queueRef.current.length > 0) {
      const tasks = queueRef.current.splice(0);
      for (const task of tasks) task();
    }
  }, [waiting]);

  const delay = React.useMemo<PendingQueue>(() => {
    const fn = (...rawArgs: any[]) => {
      const task =
        typeof rawArgs[0] === "function"
          ? () => rawArgs[0](...rawArgs.slice(1))
          : () => rawArgs[0][rawArgs[1]](...rawArgs.slice(2));

      if (waitingRef.current) {
        queueRef.current.push(task);
      } else {
        task();
      }
    };

    fn.clear = () => {
      queueRef.current.length = 0;
    };

    return fn as PendingQueue;
  }, []);

  return [delay];
}
