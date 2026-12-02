"use client";

import { useEffect } from "react";

/**
 * Hành vi bàn phím tối thiểu cho modal admin: Escape để đóng và trả focus về
 * phần tử đã mở modal. Gọi hook ngay trước `if (!isOpen) return null;`.
 */
export function useModalA11y(isOpen: boolean, onClose: () => void) {
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, [isOpen, onClose]);
}
