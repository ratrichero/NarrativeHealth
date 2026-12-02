"use client";

import { useEffect, useState } from "react";

/**
 * Trả về `value` sau khi nó ngừng đổi `delayMs` — dùng cho ô tìm kiếm admin
 * để mỗi ký tự không thành một request DB.
 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
