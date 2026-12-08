import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "@/components/ui/button";

describe("Button", () => {
  it("renders a labeled button", () => {
    render(<Button>Save locally</Button>);
    expect(screen.getByRole("button", { name: "Save locally" })).toBeInTheDocument();
  });
});
