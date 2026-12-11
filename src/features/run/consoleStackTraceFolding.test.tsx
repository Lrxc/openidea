import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, within } from "@testing-library/react";
import { useProject } from "@/platform/project";
import { ConsoleModel } from "./console";
import { ConsoleView, foldRows } from "./ConsoleView";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 20,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, start: index * 20, key: index })),
    scrollToIndex: () => {},
    measureElement: () => {},
    measure: () => {},
  }),
}));

const HEADER = "java.lang.ArithmeticException: / by zero\n";

/** `count` stack trace frames, as a Java agent prints them. */
const frames = (count: number) =>
  Array.from({ length: count }, (_, i) => `\tat com.acme.deep.Type${i}.frame${i}(Type${i}.java:${i + 1})`).join("\n");

function model(text: string): ConsoleModel {
  const m = new ConsoleModel();
  m.append({ kind: "stderr", text });
  m.flush();
  return m;
}

const shown = (lines: ReturnType<typeof model>["lines"], rows: ReturnType<typeof foldRows>) =>
  rows.map((row) =>
    row.kind === "fold"
      ? `fold ${row.fold.count} ${row.fold.kind}`
      : `${lines[row.index]!.text.trim()}${row.fold ? ` +${row.fold.count}` : ""}`,
  );

beforeEach(() => {
  useProject.setState({ settings: null });
});

afterEach(() => act(() => undefined));

describe("stack trace folding", () => {
  it("keeps the first frames and folds the rest into one row", () => {
    const m = model(HEADER + frames(10) + "\n");
    const rows = foldRows(m.lines, [], new Set(), 8);
    expect(rows.filter((r) => r.kind === "line")).toHaveLength(9);
    const fold = rows.find((r) => r.kind === "fold");
    expect(fold && "fold" in fold ? [fold.fold.count, fold.fold.kind] : null).toEqual([2, "frames"]);
    // A frames fold is a placeholder of its own, never attached to the frame before it.
    expect(rows.at(-1)).toMatchObject({ kind: "fold" });
  });

  it("opens the folded frames when expanded", () => {
    const m = model(HEADER + frames(10) + "\n");
    const first = m.lines[9]!.id;
    const rows = foldRows(m.lines, [], new Set([first]), 8);
    expect(rows.filter((r) => r.kind === "line")).toHaveLength(11);
    expect(rows.some((r) => r.kind === "fold")).toBe(false);
  });

  it("does not fold a trace within the limit, or with folding off", () => {
    const m = model(HEADER + frames(8) + "\n");
    expect(foldRows(m.lines, [], new Set(), 8).some((r) => r.kind === "fold")).toBe(false);
    const long = model(HEADER + frames(20) + "\n");
    expect(foldRows(long.lines, [], new Set(), null).some((r) => r.kind === "fold")).toBe(false);
  });

  it("counts ... N more lines as frames", () => {
    const m = model(HEADER + frames(8) + "\n\t... 3 more\n" + frames(2) + "\n");
    const fold = foldRows(m.lines, [], new Set(), 8).find((r) => r.kind === "fold");
    expect(fold && "fold" in fold ? fold.fold.count : 0).toBe(3);
  });

  it("leaves the internal-line folds inside the visible frames alone", () => {
    const m = model(`Error\n\tat org.junit.A\n\tat org.junit.B\n${frames(10)}\n`);
    const rows = foldRows(m.lines, ["at org.junit."], new Set(), 8);
    // The two JUnit frames fold onto the header line; the trace tail folds separately.
    expect(shown(m.lines, rows)).toEqual([
      "Error +2",
      ...Array.from({ length: 6 }, (_, i) => `at com.acme.deep.Type${i}.frame${i}(Type${i}.java:${i + 1})`),
      "fold 4 frames",
    ]);
  });
});

describe("stack trace folding in the console", () => {
  function log(text: string) {
    const m = model(text);
    const { container } = render(
      <ConsoleView model={m} version={1} softWrap={false} follow={false} onFollowChange={() => {}} cwd="/" />,
    );
    return within(container).getByRole("log");
  }

  it("shows <N folded frames>, expands it, and collapses it again", () => {
    const el = log(HEADER + frames(10) + "\n");
    expect(el.textContent).not.toContain("frame9");
    const expand = within(el).getByRole("button", { name: "<2 folded frames>" });
    fireEvent.click(expand);
    expect(el.textContent).toContain("frame9");
    fireEvent.click(within(el).getByRole("button", { name: "Collapse folded lines" }));
    expect(el.textContent).not.toContain("frame9");
  });

  it("stays flat when Settings › Console turns the folding off", () => {
    useProject.setState({ settings: { console: { foldStackTraces: false } } as never });
    const el = log(HEADER + frames(10) + "\n");
    expect(el.textContent).toContain("frame9");
    expect(within(el).queryByText("<2 folded frames>")).toBeNull();
  });

  it("follows the setting's frame count", () => {
    useProject.setState({ settings: { console: { foldStackTracesAfter: 2 } } as never });
    const el = log(HEADER + frames(5) + "\n");
    expect(within(el).getByRole("button", { name: "<3 folded frames>" })).toBeTruthy();
  });
});
