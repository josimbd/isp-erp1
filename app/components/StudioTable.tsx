import {
  Children,
  cloneElement,
  createContext,
  Fragment,
  isValidElement,
  useContext,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { useUiLanguage } from "../lib/use-ui-language";

export type GridColumn = {
  id: string;
  table: string;
  key: string;
  word: string;
  en: string;
  bn: string;
};
export type PageGrid = { columns: GridColumn[]; hidden: string[] };
export const StudioGridContext = createContext<PageGrid | null>(null);

type CellProps = { children?: ReactNode; colSpan?: number };
type TableProps = ComponentProps<"table"> & {
  tableId: string;
  columnKeys?: string[];
};

/** Project header and body with the same logical column positions during SSR and navigation. */
export function StudioTable({
  tableId,
  columnKeys,
  children,
  ...props
}: TableProps) {
  const grid = useContext(StudioGridContext);
  const { language, word } = useUiLanguage();
  const registered = grid?.columns.filter((column) => column.table === tableId);
  if (!grid || !registered?.length) return <table {...props}>{children}</table>;
  const byKey = new Map(registered.map((column) => [column.key, column]));
  const columns = columnKeys
    ? columnKeys.map((key) => byKey.get(key))
    : registered;
  const hidden = new Set(grid.hidden);
  const visible = (index: number) => !hidden.has(columns[index]?.id ?? "");
  if (columns.length && !columns.some((_, index) => visible(index)))
    return null;

  function projectRow(row: ReactElement<CellProps>) {
    let position = 0;
    const cells = Children.map(row.props.children, (cell) => {
      if (
        !isValidElement<CellProps>(cell) ||
        (cell.type !== "th" && cell.type !== "td")
      )
        return cell;
      const start = position;
      const span = cell.props.colSpan || 1;
      position += span;
      const slots = Array.from({ length: span }, (_, offset) => start + offset);
      const remaining = slots.filter(
        (index) =>
          (index < columns.length || !columns.length) && visible(index),
      ).length;
      if (columns.length && !remaining && (span > 1 || start < columns.length))
        return null;
      const descriptor = columns[start];
      const content =
        cell.type === "th" &&
        descriptor &&
        typeof cell.props.children === "string"
          ? (word(descriptor.word) ?? descriptor[language])
          : cell.props.children;
      return cloneElement(
        cell,
        span > 1 && columns.length ? { colSpan: Math.max(1, remaining) } : {},
        content,
      );
    });
    return cloneElement(row, {}, cells);
  }
  function project(node: ReactNode): ReactNode {
    if (!isValidElement<CellProps>(node)) return node;
    if (node.type === "tr") return projectRow(node);
    if (
      node.type === Fragment ||
      node.type === "thead" ||
      node.type === "tbody" ||
      node.type === "tfoot"
    )
      return cloneElement(node, {}, Children.map(node.props.children, project));
    return node;
  }
  return <table {...props}>{Children.map(children, project)}</table>;
}
