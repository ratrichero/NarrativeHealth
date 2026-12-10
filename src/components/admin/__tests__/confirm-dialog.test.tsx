/** @jest-environment jsdom */

/**
 * ConfirmDialog typed confirmation:
 *   - the confirm button stays disabled until the exact phrase is typed;
 *   - closing and reopening starts with an empty input (regression: the typed
 *     phrase used to leak into the next dialog).
 */

import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { ConfirmDialog } from "../ConfirmDialog";

function dialog(open: boolean, overrides: Partial<React.ComponentProps<typeof ConfirmDialog>> = {}) {
  return (
    <ConfirmDialog
      open={open}
      title="Xoá 25 items?"
      description="Hành động này không thể hoàn tác."
      confirmLabel="Xoá"
      typedConfirm="25"
      onCancel={jest.fn()}
      onConfirm={jest.fn()}
      {...overrides}
    />
  );
}

afterEach(cleanup);

describe("ConfirmDialog typed confirmation", () => {
  it("chỉ bật nút xác nhận khi gõ đúng cụm từ", () => {
    const onConfirm = jest.fn();
    render(dialog(true, { onConfirm }));

    const confirmButton = screen.getByRole("button", { name: "Xoá" }) as HTMLButtonElement;
    const input = screen.getByRole("textbox") as HTMLInputElement;

    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "2" } });
    expect(confirmButton.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "25" } });
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("mở lại dialog không giữ cụm từ đã gõ ở lần trước", () => {
    const { rerender } = render(dialog(true));

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "25" } });
    expect((screen.getByRole("button", { name: "Xoá" }) as HTMLButtonElement).disabled).toBe(false);

    rerender(dialog(false));
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(dialog(true));
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "Xoá" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Escape gọi onCancel", () => {
    const onCancel = jest.fn();
    render(dialog(true, { onCancel }));

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
