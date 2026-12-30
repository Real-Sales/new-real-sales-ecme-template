import {
    useMemo,
    useRef,
    useEffect,
    useState,
    useImperativeHandle,
} from 'react'
import classNames from 'classnames'
import Table from '@/components/ui/Table'
import Pagination from '@/components/ui/Pagination'
import Select from '@/components/ui/Select'
import Checkbox from '@/components/ui/Checkbox'
import TableRowSkeleton from './loaders/TableRowSkeleton'
import Loading from './Loading'
import FileNotFound from '@/assets/svg/FileNotFound'
import useResponsive from '@/utils/hooks/useResponsive'
import {
    useReactTable,
    getCoreRowModel,
    getFilteredRowModel,
    getPaginationRowModel,
    getSortedRowModel,
    flexRender,
    ColumnDef,
    ColumnSort,
    Row,
    CellContext,
} from '@tanstack/react-table'
import type { TableProps } from '@/components/ui/Table'
import type { SkeletonProps } from '@/components/ui/Skeleton'
import type { Ref, ChangeEvent, ReactNode } from 'react'
import type { CheckboxProps } from '@/components/ui/Checkbox'

export type OnSortParam = { order: 'asc' | 'desc' | ''; key: string | number }

type DataTableProps<T> = {
    columns: ColumnDef<T>[]
    customNoDataIcon?: ReactNode
    data?: unknown[]
    loading?: boolean
    noData?: boolean
    instanceId?: string
    onCheckBoxChange?: (checked: boolean, row: T) => void
    onIndeterminateCheckBoxChange?: (checked: boolean, rows: Row<T>[]) => void
    onPaginationChange?: (page: number) => void
    onSelectChange?: (num: number) => void
    onSort?: (sort: OnSortParam) => void
    pageSizes?: number[]
    selectable?: boolean
    skeletonAvatarColumns?: number[]
    skeletonAvatarProps?: SkeletonProps
    pagingData?: {
        total: number
        pageIndex: number
        pageSize: number
    }
    checkboxChecked?: (row: T) => boolean
    indeterminateCheckboxChecked?: (row: Row<T>[]) => boolean
    rowClassName?: (row: T) => string | undefined
    ref?: Ref<DataTableResetHandle | HTMLTableElement>
} & TableProps

type CheckBoxChangeEvent = ChangeEvent<HTMLInputElement>

interface IndeterminateCheckboxProps extends Omit<CheckboxProps, 'onChange'> {
    onChange: (event: CheckBoxChangeEvent) => void
    indeterminate: boolean
    onCheckBoxChange?: (event: CheckBoxChangeEvent) => void
    onIndeterminateCheckBoxChange?: (event: CheckBoxChangeEvent) => void
}

const { Tr, Th, Td, THead, TBody, Sorter } = Table

const IndeterminateCheckbox = (props: IndeterminateCheckboxProps) => {
    const {
        indeterminate,
        onChange,
        onCheckBoxChange,
        onIndeterminateCheckBoxChange,
        ...rest
    } = props

    const ref = useRef<HTMLInputElement>(null)

    useEffect(() => {
        if (typeof indeterminate === 'boolean' && ref.current) {
            ref.current.indeterminate = !rest.checked && indeterminate
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ref, indeterminate])

    const handleChange = (e: CheckBoxChangeEvent) => {
        onChange(e)
        onCheckBoxChange?.(e)
        onIndeterminateCheckBoxChange?.(e)
    }

    return (
        <Checkbox
            ref={ref}
            className="mb-0"
            onChange={(_, e) => handleChange(e)}
            {...rest}
        />
    )
}

export type DataTableResetHandle = {
    resetSorting: () => void
    resetSelected: () => void
}

function DataTable<T>(props: DataTableProps<T>) {
    const {
        skeletonAvatarColumns,
        columns: columnsProp = [],
        data = [],
        customNoDataIcon,
        loading,
        noData,
        onCheckBoxChange,
        onIndeterminateCheckBoxChange,
        onPaginationChange,
        onSelectChange,
        onSort,
        pageSizes = [10, 25, 50, 100],
        selectable = false,
        skeletonAvatarProps,
        pagingData = {
            total: 0,
            pageIndex: 1,
            pageSize: 10,
        },
        checkboxChecked,
        indeterminateCheckboxChecked,
        rowClassName,
        instanceId = 'data-table',
        ref,
        ...rest
    } = props

    const { pageSize, pageIndex, total } = pagingData
    // A phone has no room for columns: each row becomes a card, with the column names as labels
    const { smaller } = useResponsive()
    const stacked = smaller.md

    const [sorting, setSorting] = useState<ColumnSort[] | null>(null)

    const pageSizeOption = useMemo(
        () =>
            pageSizes.map((number) => ({
                value: number,
                label: `${number} / page`,
            })),
        [pageSizes],
    )

    useEffect(() => {
        if (Array.isArray(sorting)) {
            const sortOrder =
                sorting.length > 0 ? (sorting[0].desc ? 'desc' : 'asc') : ''
            const id = sorting.length > 0 ? sorting[0].id : ''
            onSort?.({ order: sortOrder, key: id })
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sorting])

    const handleIndeterminateCheckBoxChange = (
        checked: boolean,
        rows: Row<T>[],
    ) => {
        if (!loading) {
            onIndeterminateCheckBoxChange?.(checked, rows)
        }
    }

    const handleCheckBoxChange = (checked: boolean, row: T) => {
        if (!loading) {
            onCheckBoxChange?.(checked, row)
        }
    }

    const finalColumns: ColumnDef<T>[] = useMemo(() => {
        const columns = columnsProp

        if (selectable) {
            return [
                {
                    id: 'select',
                    maxSize: 50,
                    header: ({ table }) => (
                        <IndeterminateCheckbox
                            checked={
                                indeterminateCheckboxChecked
                                    ? indeterminateCheckboxChecked(
                                          table.getRowModel().rows,
                                      )
                                    : table.getIsAllRowsSelected()
                            }
                            indeterminate={table.getIsSomeRowsSelected()}
                            onChange={table.getToggleAllRowsSelectedHandler()}
                            onIndeterminateCheckBoxChange={(e) => {
                                handleIndeterminateCheckBoxChange(
                                    e.target.checked,
                                    table.getRowModel().rows,
                                )
                            }}
                        />
                    ),
                    cell: ({ row }) => (
                        <IndeterminateCheckbox
                            checked={
                                checkboxChecked
                                    ? checkboxChecked(row.original)
                                    : row.getIsSelected()
                            }
                            disabled={!row.getCanSelect()}
                            indeterminate={row.getIsSomeSelected()}
                            onChange={row.getToggleSelectedHandler()}
                            onCheckBoxChange={(e) =>
                                handleCheckBoxChange(
                                    e.target.checked,
                                    row.original,
                                )
                            }
                        />
                    ),
                },
                ...columns,
            ]
        }
        return columns
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [columnsProp, selectable, loading, checkboxChecked])

    const table = useReactTable({
        data,
        // eslint-disable-next-line  @typescript-eslint/no-explicit-any
        columns: finalColumns as ColumnDef<unknown | object | any[], any>[],
        getCoreRowModel: getCoreRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
        getPaginationRowModel: getPaginationRowModel(),
        getSortedRowModel: getSortedRowModel(),
        manualPagination: true,
        manualSorting: !!onSort,
        onSortingChange: (sorter) => {
            setSorting(sorter as ColumnSort[])
        },
        state: {
            sorting: sorting as ColumnSort[],
        },
    })

    const resetSorting = () => {
        table.resetSorting()
    }

    const resetSelected = () => {
        table.resetRowSelection(true)
    }

    useImperativeHandle(ref, () => ({
        resetSorting,
        resetSelected,
    }))

    const handlePaginationChange = (page: number) => {
        if (!loading) {
            resetSelected()
            onPaginationChange?.(page)
        }
    }

    const handleSelectChange = (value?: number) => {
        if (!loading) {
            onSelectChange?.(Number(value))
        }
    }

    const emptyState = (
        <div className="flex flex-col items-center gap-4">
            {customNoDataIcon ? (
                customNoDataIcon
            ) : (
                <>
                    <FileNotFound />
                    <span className="font-semibold">No data found!</span>
                </>
            )}
        </div>
    )

    const pager = (
        <div className="flex flex-wrap items-center justify-between gap-3 mt-4">
            <Pagination
                pageSize={pageSize}
                currentPage={pageIndex}
                total={total}
                onChange={handlePaginationChange}
            />
            <div style={{ minWidth: 130 }}>
                <Select
                    instanceId={instanceId}
                    size="sm"
                    menuPlacement="top"
                    isSearchable={false}
                    value={pageSizeOption.filter(
                        (option) => option.value === pageSize,
                    )}
                    options={pageSizeOption}
                    onChange={(option) => handleSelectChange(option?.value)}
                />
            </div>
        </div>
    )

    if (stacked) {
        const headers = table.getHeaderGroups().at(-1)?.headers ?? []
        const labelOf = (columnId: string) => {
            const header = headers.find((item) => item.column.id === columnId)
            return header && !header.isPlaceholder
                ? flexRender(header.column.columnDef.header, header.getContext())
                : null
        }
        const sortable = headers.filter((header) => header.column.getCanSort())
        const selectAll = headers.find((header) => header.column.id === 'select')
        const rows = table.getRowModel().rows.slice(0, pageSize)
        return (
            <Loading loading={Boolean(loading && data.length !== 0)} type="cover">
                <div className="data-table-stacked">
                    {(selectAll || sortable.length > 0) && !noData ? (
                        <div className="mb-3 flex items-center gap-2 overflow-x-auto pb-1">
                            {selectAll ? (
                                <span className="flex shrink-0 items-center">
                                    {flexRender(
                                        selectAll.column.columnDef.header,
                                        selectAll.getContext(),
                                    )}
                                </span>
                            ) : null}
                            {sortable.map((header) => (
                                <button
                                    key={header.id}
                                    type="button"
                                    className={classNames(
                                        'inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-semibold',
                                        header.column.getIsSorted()
                                            ? 'border-primary/50 text-primary'
                                            : 'border-gray-200 text-gray-600 dark:border-white/10 dark:text-gray-300',
                                        loading && 'pointer-events-none',
                                    )}
                                    onClick={header.column.getToggleSortingHandler()}
                                >
                                    {flexRender(
                                        header.column.columnDef.header,
                                        header.getContext(),
                                    )}
                                    <Sorter sort={header.column.getIsSorted()} />
                                </button>
                            ))}
                        </div>
                    ) : null}
                    {loading && data.length === 0 ? (
                        <div className="space-y-3">
                            {Array.from({ length: Math.min(pageSize, 4) }, (_, i) => (
                                <div
                                    key={i}
                                    className="h-28 animate-pulse rounded-2xl border border-gray-200 bg-gray-100/60 dark:border-white/10 dark:bg-white/5"
                                />
                            ))}
                        </div>
                    ) : noData ? (
                        <div className="py-10">{emptyState}</div>
                    ) : (
                        <ul className="space-y-3">
                            {rows.map((row) => {
                                const cells = row.getVisibleCells()
                                const pick = cells.find((cell) => cell.column.id === 'select')
                                const rest = cells.filter((cell) => cell !== pick)
                                const [lead, ...others] = rest
                                return (
                                    <li
                                        key={row.id}
                                        className={classNames(
                                            'rounded-2xl border border-gray-200 bg-white/60 p-4 dark:border-white/10 dark:bg-white/[0.03]',
                                            rowClassName?.(row.original as T),
                                        )}
                                    >
                                        <div className="flex items-start gap-3">
                                            {pick ? (
                                                <div className="shrink-0 pt-0.5">
                                                    {flexRender(pick.column.columnDef.cell, pick.getContext())}
                                                </div>
                                            ) : null}
                                            <div className="min-w-0 flex-1 break-words font-semibold text-gray-900 dark:text-white">
                                                {lead
                                                    ? flexRender(lead.column.columnDef.cell, lead.getContext())
                                                    : null}
                                            </div>
                                        </div>
                                        {others.length > 0 ? (
                                            <dl className="mt-3 space-y-2.5 border-t border-gray-200 pt-3 dark:border-white/10">
                                                {others.map((cell) => {
                                                    const label = labelOf(cell.column.id)
                                                    return (
                                                        <div
                                                            key={cell.id}
                                                            className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5"
                                                        >
                                                            {label ? (
                                                                <dt className="shrink-0 pt-0.5 text-[11px] font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                                                                    {label}
                                                                </dt>
                                                            ) : null}
                                                            <dd
                                                                className={classNames(
                                                                    'min-w-0 max-w-full overflow-x-auto break-words text-sm',
                                                                    label
                                                                        ? 'flex flex-wrap justify-end text-right'
                                                                        : 'w-full',
                                                                )}
                                                            >
                                                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                                            </dd>
                                                        </div>
                                                    )
                                                })}
                                            </dl>
                                        ) : null}
                                    </li>
                                )
                            })}
                        </ul>
                    )}
                </div>
                {pager}
            </Loading>
        )
    }

    return (
        <Loading loading={Boolean(loading && data.length !== 0)} type="cover">
            <Table {...rest}>
                <THead>
                    {table.getHeaderGroups().map((headerGroup) => (
                        <Tr key={headerGroup.id}>
                            {headerGroup.headers.map((header) => {
                                return (
                                    <Th
                                        key={header.id}
                                        colSpan={header.colSpan}
                                    >
                                        {header.isPlaceholder ? null : (
                                            <div
                                                className={classNames(
                                                    header.column.getCanSort() &&
                                                        'cursor-pointer select-none point',
                                                    loading &&
                                                        'pointer-events-none',
                                                )}
                                                onClick={header.column.getToggleSortingHandler()}
                                            >
                                                {flexRender(
                                                    header.column.columnDef
                                                        .header,
                                                    header.getContext(),
                                                )}
                                                {header.column.getCanSort() && (
                                                    <Sorter
                                                        sort={header.column.getIsSorted()}
                                                    />
                                                )}
                                            </div>
                                        )}
                                    </Th>
                                )
                            })}
                        </Tr>
                    ))}
                </THead>
                {loading && data.length === 0 ? (
                    <TableRowSkeleton
                        columns={(finalColumns as Array<T>).length}
                        rows={pagingData.pageSize}
                        avatarInColumns={skeletonAvatarColumns}
                        avatarProps={skeletonAvatarProps}
                    />
                ) : (
                    <TBody>
                        {noData ? (
                            <Tr>
                                <Td
                                    className="hover:bg-transparent"
                                    colSpan={finalColumns.length}
                                >
                                    {emptyState}
                                </Td>
                            </Tr>
                        ) : (
                            table
                                .getRowModel()
                                .rows.slice(0, pageSize)
                                .map((row) => {
                                    return (
                                        <Tr
                                            key={row.id}
                                            className={rowClassName?.(
                                                row.original as T,
                                            )}
                                        >
                                            {row
                                                .getVisibleCells()
                                                .map((cell) => {
                                                    return (
                                                        <Td
                                                            key={cell.id}
                                                            style={{
                                                                width: cell.column.getSize(),
                                                            }}
                                                        >
                                                            {flexRender(
                                                                cell.column
                                                                    .columnDef
                                                                    .cell,
                                                                cell.getContext(),
                                                            )}
                                                        </Td>
                                                    )
                                                })}
                                        </Tr>
                                    )
                                })
                        )}
                    </TBody>
                )}
            </Table>
            {pager}
        </Loading>
    )
}

export type { ColumnDef, Row, CellContext }
export default DataTable
