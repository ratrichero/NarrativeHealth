"use client";

import { useEffect, useRef } from "react";

type Props = {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  label: string;
};

/**
 * Checkbox "chọn tất cả" có trạng thái indeterminate khi chỉ một phần bản ghi
 * đang được chọn — trước đây ô này trông như chưa chọn gì.
 */
export function SelectAllCheckbox({ checked, indeterminate, onChange, label }: Props) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate) && !checked;
  }, [indeterminate, checked]);

  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}
