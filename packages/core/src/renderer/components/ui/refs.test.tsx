/* @vitest-environment jsdom */
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Input } from "./input";
import { Dialog, DialogOverlay, DialogPortal } from "./dialog";

afterEach(cleanup);

describe("React 18 primitive refs", () => {
  it("exposes the native input to search focus callers", () => {
    const ref = createRef<HTMLInputElement>();
    render(<Input ref={ref} aria-label="search" />);
    ref.current?.focus();
    expect(ref.current).toBe(screen.getByRole("textbox"));
    expect(document.activeElement).toBe(ref.current);
  });

  it("forwards the Radix overlay ref through its portal", () => {
    const ref = createRef<HTMLDivElement>();
    render(<Dialog open><DialogPortal><DialogOverlay ref={ref} data-testid="overlay" /></DialogPortal></Dialog>);
    expect(ref.current).toBe(screen.getByTestId("overlay"));
  });
});
