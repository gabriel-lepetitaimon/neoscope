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
