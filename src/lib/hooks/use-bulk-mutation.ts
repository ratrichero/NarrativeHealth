"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export interface BulkResult {
  processed: number;
  succeeded: number;
  failed: number;
  errors?: { id: number | string; message: string }[];
}

export function useBulkMutation<TId = number>({
  mutationFn,
  invalidateKeys = [],
  onSuccess,
  onError,
}: {
  mutationFn: (ids: TId[]) => Promise<BulkResult>;
  invalidateKeys?: unknown[][];
  onSuccess?: (result: BulkResult) => void;
  onError?: (err: Error) => void;
}) {
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState(0);

  const mutation = useMutation({
    mutationFn: async (ids: TId[]) => {
      setProgress(0);
      const result = await mutationFn(ids);
      setProgress(100);
      return result;
    },
    onSuccess: (result) => {
      invalidateKeys.forEach((key) => queryClient.invalidateQueries({ queryKey: key }));
      onSuccess?.(result);
    },
    onError: (err: Error) => {
      onError?.(err);
    },
  });

  return {
    mutate: mutation.mutate,
    isPending: mutation.isPending,
    progress,
    result: mutation.data,
    error: mutation.error,
  };
}
