import { useState } from "react";
import { useModalA11y } from "@/lib/hooks/use-modal-a11y";

export interface AdminModalState<T = any> {
  isOpen: boolean;
  mode: "add" | "edit";
  data?: T;
}

export function useModalState<T = any>() {
  const [modal, setModal] = useState<AdminModalState<T>>({ isOpen: false, mode: "add" });
  useModalA11y(modal.isOpen, () => setModal({ isOpen: false, mode: "add" }));
  const openAdd = () => setModal({ isOpen: true, mode: "add" });
  const openEdit = (data: T) => setModal({ isOpen: true, mode: "edit", data });
  const close = () => setModal({ isOpen: false, mode: "add" });
  return { modal, setModal, openAdd, openEdit, close };
}
