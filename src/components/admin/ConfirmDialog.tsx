"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { useModalA11y } from "@/lib/hooks/use-modal-a11y";

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  description?: string;
  confirmLabel?: string;
  typedConfirm?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

export function ConfirmDialog(props: ConfirmDialogProps) {
  if (!props.open) return null;
  // Mount the body only while open so the typed confirmation phrase can never
  // leak from a previous dialog into the next one.
  return <ConfirmDialogBody {...props} />;
}

function ConfirmDialogBody({
  title,
  description,
  confirmLabel = "Xác nhận",
  typedConfirm,
  busy,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  useModalA11y(true, onCancel);

  const ready = !typedConfirm || typed === typedConfirm;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-700 bg-slate-900 p-5 shadow-xl">
        <h2 id="confirm-dialog-title" className="text-lg font-semibold text-white">
          {title}
        </h2>
        {description ? <p className="mt-2 text-sm text-slate-400">{description}</p> : null}
        {typedConfirm ? (
          <label className="mt-4 block text-xs text-slate-400">
            Gõ <strong className="text-slate-200">{typedConfirm}</strong> để xác nhận
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              className="mt-1 w-full rounded border border-slate-700 bg-slate-800 px-3 py-2 text-sm text-white focus:outline-none focus:ring-1 focus:ring-cyan-500"
              autoFocus
            />
          </label>
        ) : null}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Huỷ
          </Button>
          <Button variant="danger" onClick={onConfirm} loading={busy} disabled={!ready}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
