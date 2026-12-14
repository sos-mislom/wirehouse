import { useEffect, useId, useState, type ReactNode } from "react";
import { Checkbox, IconButton, Select } from "../../ui";
import { ResponsiveTable } from "../../ResponsiveTable";
import { ActionIcon } from "./ActionIcon";
import { initialPageSize } from "./register-preferences";
import { FilterBar, FilterSearch } from "./FilterBar";
import {RegisterExport,type RegisterExportOptions} from './RegisterExport';
export type ServerPagination = {
  query: string;
  offset: number;
  limit: number;
  total: number;
  loading: boolean;
  setQuery: (value: string) => void;
  setOffset: (value: number) => void;
  setLimit: (value: number) => void;
};
export function Register<T extends { id: string }>({
  title,
  rows,
  columns,
  searchText,
  selectedId,
  onSelect,
  filters,
  action,
  toolbarAction,
  empty = "Записей пока нет.",
  filtersActive,
  pagination,
  loading = false,
  details,
  groupBy,
  searchable = true,
  exportOptions,
}: {
  title: string;
  rows: T[];
  columns: {
    key: string;
    label: string;
    render: (row: T) => ReactNode;
    optional?: boolean;
    exportable?:boolean;
    align?: "start" | "end";
  }[];
  loading?: boolean;
  /** Bounded read-only summaries can omit search while retaining view settings. */
  searchable?: boolean;
  exportOptions?:RegisterExportOptions;
  details?: { rowId: string; render: (row: T) => ReactNode };
  /** Rows must already be ordered by group before filtering and pagination. */
  groupBy?: (row: T) => { key: string; label: string };
  selectedId?: string;
  onSelect?: (row: T) => void;
  filters?: ReactNode;
  /** Whether the `filters` narrow the rows; unknown keeps the filter bar. */
  filtersActive?: boolean;
  action?: ReactNode;
  /** Primary action beside search; rare list actions remain in view options. */
  toolbarAction?: ReactNode;
  empty?: string;
} & (
  | { pagination: ServerPagination; searchText?: never }
  | { pagination?: undefined; searchText: (row: T) => string }
)) {
  const [query, setQuery] = useState(""),
    [page, setPage] = useState(1),
    [pageSize, setPageSize] = useState(() => initialPageSize(title)),
    [settingsOpen, setSettingsOpen] = useState(false),
    [density, setDensity] = useState(() => {
      try {
        return localStorage.getItem(`register-density:${title}`) ===
          "comfortable"
          ? "comfortable"
          : "compact";
      } catch {
        return "compact";
      }
    }),
    [hidden, setHidden] = useState<string[]>(() => {
      try {
        const values = JSON.parse(
          localStorage.getItem(`register-columns:${title}`) ?? "[]",
        );
        return Array.isArray(values)
          ? values.filter((v) => columns.some((c) => c.optional && c.key === v))
          : [];
      } catch {
        return [];
      }
    }),
    id = useId();
  useEffect(() => {
    try {
      localStorage.setItem(`register-density:${title}`, density);
      localStorage.setItem(`register-columns:${title}`, JSON.stringify(hidden));
      localStorage.setItem(
        `register-page-size:${title}`,
        String(pagination?.limit ?? pageSize),
      );
    } catch {
      /* View preferences never block business operations. */
    }
  }, [title, density, hidden, pageSize, pagination?.limit]);
  const visible = pagination
      ? rows
      : rows.filter(
          (r) =>
            !searchable ||
            searchText!(r)
              .toLocaleLowerCase("ru")
              .includes(query.toLocaleLowerCase("ru")),
        ),
    total = pagination ? pagination.total : visible.length,
    size = pagination?.limit ?? pageSize,
    cols = columns.filter((c) => !hidden.includes(c.key)),
    pageCount = Math.max(1, Math.ceil(total / size)),
    currentPage = pagination
      ? Math.floor(pagination.offset / size) + 1
      : Math.min(page, pageCount),
    offset = pagination?.offset ?? (currentPage - 1) * size,
    pending = pagination?.loading ?? loading,
    pageRows = pagination ? visible : visible.slice(offset, offset + size),
    searching = searchable && Boolean(pagination ? pagination.query : query),
    narrowed = searching || filtersActive === true,
    // Nothing exists yet: a search field and filters over an empty set only
    // add noise (a tenant without accounts saw four controls and "0").
    nothingToFilter =
      !pending &&
      total === 0 &&
      !searching &&
      (filters ? filtersActive === false : true);
  const changePage = (next: number) => {
    if (pagination) pagination.setOffset((next - 1) * size);
    else setPage(next);
    document.getElementById(id + "-heading")?.focus();
  };
  const settingsButton = (
    <IconButton
      label={`Вид таблицы: ${title}`}
      aria-expanded={settingsOpen}
      aria-controls={id + "-settings"}
      onClick={() => setSettingsOpen(!settingsOpen)}
    >
      <ActionIcon name="settings" />
    </IconButton>
  );
  const exportAction=exportOptions?<RegisterExport title={title} options={exportOptions} ids={visible.map(row=>row.id)} columns={cols.filter(c=>c.exportable!==false&&c.key!=='actions').map(c=>c.key)} query={pagination?.query??query} disabled={pending}/>:null;
  return (
    <section
      className={`data-register data-register--${density}`}
      aria-label={title}
      aria-busy={pending}
    >
      <div className="register-heading">
        <h3 id={id + "-heading"} tabIndex={-1}>
          {title} <small>{total}</small>
          <span
            className="register-progress"
            data-pending={pending || undefined}
            aria-hidden="true"
          />
        </h3>
        {toolbarAction ? null : !searchable && !filters && !nothingToFilter ? (
          <div className="mvp-actions">
            {action}
            {exportAction}
            {settingsButton}
          </div>
        ) : (
          (action||exportAction)?<div className='mvp-actions'>{action}{exportAction}</div>:null
        )}
      </div>
      {(!nothingToFilter || toolbarAction) && (searchable || filters) && (
        <FilterBar actions={settingsButton} className={toolbarAction ? "filter-bar--primary-action" : undefined}>
          {searchable && (
            <FilterSearch
              label={`Поиск: ${title}`}
              value={pagination?.query ?? query}
              onChange={(value) => {
                if (pagination) pagination.setQuery(value);
                else setQuery(value);
                setPage(1);
              }}
            />
          )}
          {toolbarAction}
          {filters}
        </FilterBar>
      )}
      {settingsOpen && (
        <div className="register-options" id={id + "-settings"}>
          {toolbarAction && (action || exportAction) ? (
            <div className="mvp-actions">{action}{exportAction}</div>
          ) : null}
          <label>
            Плотность
            <Select
              value={density}
              onChange={(e) => setDensity(e.target.value)}
            >
              <option value="compact">Компактная</option>
              <option value="comfortable">Свободная</option>
            </Select>
          </label>
          <label>
            Записей на странице
            <Select
              value={size}
              onChange={(e) => {
                if (pagination) pagination.setLimit(Number(e.target.value));
                else setPageSize(Number(e.target.value));
                setPage(1);
              }}
            >
              {[10, 25, 50, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </Select>
          </label>
          {columns.some((c) => c.optional) && (
            <fieldset className="register-columns">
              <legend>Показывать столбцы</legend>
              {columns
                .filter((c) => c.optional)
                .map((c) => (
                  <Checkbox
                    key={c.key}
                    checked={!hidden.includes(c.key)}
                    onChange={(e) =>
                      setHidden(
                        e.target.checked
                          ? hidden.filter((k) => k !== c.key)
                          : [...hidden, c.key],
                      )
                    }
                  >
                    {c.label}
                  </Checkbox>
                ))}
            </fieldset>
          )}
        </div>
      )}
      {pending && !pageRows.length ? (
        <div className="register-loading ui-skeleton-block" role="status">
          <span className="ui-sr-only">Загрузка записей…</span>
          {[0, 1, 2, 3, 4].map((row) => (
            <i className="ui-skeleton" aria-hidden="true" key={row} />
          ))}
        </div>
      ) : pageRows.length ? (
        <div className="mvp-table-wrap">
          <ResponsiveTable className="mvp-table register-table">
            <thead>
              <tr>
                {cols.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    className={
                      c.align === "end" ? "register-cell--end" : undefined
                    }
                  >
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {pageRows.flatMap((row, index) => [
                ...(groupBy && (!index || groupBy(pageRows[index - 1]).key !== groupBy(row).key)
                  ? [<tr key={`group:${groupBy(row).key}`} className="register-group-heading">
                      <th id={`${id}-group-${groupBy(row).key}`} colSpan={cols.length} data-label="">{groupBy(row).label}</th>
                    </tr>]
                  : []),
                <tr
                  key={row.id}
                  className={
                    row.id === selectedId ? "mvp-row-active" : undefined
                  }
                  aria-describedby={groupBy ? `${id}-group-${groupBy(row).key}` : undefined}
                  aria-selected={onSelect ? row.id === selectedId : undefined}
                  onClick={
                    onSelect
                      ? (event) => {
                          if (
                            !(event.target as HTMLElement).closest(
                              "button,a,input,select,textarea,label",
                            )
                          )
                            onSelect(row);
                        }
                      : undefined
                  }
                >
                  {cols.map((c, index) => (
                    <td
                      key={c.key}
                      className={
                        [
                          index === 0 ? "register-cell--primary" : "",
                          c.align === "end" ? "register-cell--end" : "",
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                    >
                      {c.render(row)}
                    </td>
                  ))}
                </tr>,
                ...(details?.rowId === row.id
                  ? [
                      <tr
                        key={`details:${row.id}`}
                        className="register-details-row"
                      >
                        <td colSpan={cols.length} data-label="">
                          {details.render(row)}
                        </td>
                      </tr>,
                    ]
                  : []),
              ])}
            </tbody>
          </ResponsiveTable>
        </div>
      ) : (
        <p className="empty-state">
          {narrowed ? "Ничего не найдено. Измените поиск или фильтры." : empty}
        </p>
      )}
      {pageCount > 1 && (
        <nav className="register-pagination" aria-label={`Страницы: ${title}`}>
          <span role="status">
            {offset + 1}–{Math.min(offset + size, total)} из {total}
          </span>
          <IconButton
            label="Назад"
            disabled={currentPage === 1}
            onClick={() => changePage(currentPage - 1)}
          >
            <ActionIcon name="prev" />
          </IconButton>
          <IconButton
            label="Далее"
            disabled={currentPage === pageCount}
            onClick={() => changePage(currentPage + 1)}
          >
            <ActionIcon name="next" />
          </IconButton>
        </nav>
      )}
    </section>
  );
}
