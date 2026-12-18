import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";

/**
 * Per-user preferences stored on the server, so the Mac and the iPad look the same.
 * Writes are optimistic: the UI changes at once, the server follows.
 */
export type Prefs = Record<string, unknown>;

const key = ["prefs"] as const;

export function usePrefs() {
  return useQuery({ queryKey: key, queryFn: () => api<Prefs>("/me/prefs"), staleTime: 5 * 60_000 });
}

export function useSetPref() {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (patch: Prefs) => api<Prefs>("/me/prefs", { method: "PATCH", body: patch }),
    onMutate: (patch) => {
      qc.setQueryData<Prefs>(key, (old) => {
        const next = { ...(old ?? {}) };
        for (const [k, v] of Object.entries(patch)) {
          if (v === null) delete next[k];
          else next[k] = v;
        }
        return next;
      });
    },
    onSuccess: (data) => qc.setQueryData(key, data),
    onError: () => qc.invalidateQueries({ queryKey: key }),
  });
  return useCallback((k: string, v: unknown) => m.mutate({ [k]: v }), [m]);
}

/** One preference with a default. */
export function usePref<T>(k: string, fallback: T): [T, (v: T | null) => void, boolean] {
  const prefs = usePrefs();
  const set = useSetPref();
  const value = (prefs.data?.[k] as T | undefined) ?? fallback;
  return [value, (v) => set(k, v), prefs.isSuccess];
}
