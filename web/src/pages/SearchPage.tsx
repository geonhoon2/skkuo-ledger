import { useEffect, useMemo, useState } from 'react';
import NumberFlow from '@number-flow/react';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import {
  pixel,
  Table,
  useTablePagination,
  useTableSortable,
  useTableSortableState,
  type TableColumn,
} from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { VStack } from '@astryxdesign/core/VStack';
import { Search } from 'lucide-react';
import { api, fmtKRW } from '../api';
import type { AppStatePayload, RawTxRow, SearchResponse } from '../types';

interface SearchPageProps {
  appState: AppStatePayload;
  initialQuery?: string;
}

export function SearchPage({ appState, initialQuery }: SearchPageProps) {
  const [query, setQuery] = useState(initialQuery ?? '');
  const [amount, setAmount] = useState(0);
  const [direction, setDirection] = useState<'all' | 'deposit' | 'withdrawal'>('all');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [page, setPage] = useState(1);
  const pageSize = 50;

  useEffect(() => {
    if (initialQuery !== undefined && initialQuery !== '') {
      setQuery(initialQuery);
    }
  }, [initialQuery]);

  useEffect(() => {
    if (!appState.bank.loaded) {
      setData(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      setLoading(true);
      api
        .searchTransactions({ query, amount, direction })
        .then((res) => {
          if (!cancelled) {
            setData(res);
            setPage(1);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 140);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [appState.bank.loaded, appState.bank.filename, appState.data_mode, query, amount, direction]);

  const { sortedData, sortConfig } = useTableSortableState<RawTxRow>({
    data: data?.rows ?? [],
    defaultSort: [],
  });
  const sortPlugin = useTableSortable<RawTxRow>(sortConfig);
  const paginationPlugin = useTablePagination<RawTxRow>({
    page,
    onPageChange: setPage,
    totalItems: sortedData.length,
    pageSize,
    size: 'sm',
  });
  const pageRows = sortedData.slice((page - 1) * pageSize, page * pageSize);

  const columns: TableColumn<RawTxRow>[] = useMemo(
    () => [
      {
        key: 'tx_id',
        header: '번호',
        sortable: true,
        width: pixel(72),
        renderCell: (r) => <Text type="supporting" color="secondary" hasTabularNumbers>{r.tx_id}</Text>,
      },
      {
        key: 'date_str',
        header: '거래일시',
        sortable: true,
        width: pixel(165),
        renderCell: (r) => <Text type="supporting" color="secondary" hasTabularNumbers>{r.date_str}</Text>,
      },
      {
        key: 'type',
        header: '적요',
        width: pixel(110),
        renderCell: (r) => <Text type="supporting">{r.type || '-'}</Text>,
      },
      {
        key: 'depositor',
        header: '기재내용',
        sortable: true,
        renderCell: (r) => <Text weight="semibold">{r.depositor}</Text>,
      },
      {
        key: 'withdrawal',
        header: '지급(원)',
        sortable: true,
        align: 'end',
        width: pixel(120),
        renderCell: (r) => (
          <Text color={r.withdrawal > 0 ? 'primary' : 'disabled'} weight={r.withdrawal > 0 ? 'semibold' : 'normal'} hasTabularNumbers>
            {r.withdrawal > 0 ? fmtKRW(r.withdrawal) : '-'}
          </Text>
        ),
      },
      {
        key: 'deposit',
        header: '입금(원)',
        sortable: true,
        align: 'end',
        width: pixel(120),
        renderCell: (r) => (
          <Text color={r.deposit > 0 ? 'accent' : 'disabled'} weight={r.deposit > 0 ? 'semibold' : 'normal'} hasTabularNumbers>
            {r.deposit > 0 ? fmtKRW(r.deposit) : '-'}
          </Text>
        ),
      },
      {
        key: 'balance',
        header: '잔액(원)',
        sortable: true,
        align: 'end',
        width: pixel(130),
        renderCell: (r) => <Text type="supporting" color="secondary" hasTabularNumbers>{fmtKRW(r.balance)}</Text>,
      },
      {
        key: 'memo',
        header: '메모',
        renderCell: (r) => <Text type="supporting" color="secondary">{r.memo || ''}</Text>,
      },
    ],
    [],
  );

  return (
    <VStack gap={5}>
      <Card padding={4} elevation="low">
        <VStack gap={3}>
          <HStack justify="between" align="center">
            <Heading level={3} style={{ letterSpacing: '-0.018em' }}>검색 조건</Heading>
            {loading && <Spinner size="sm" />}
          </HStack>

          <Grid columns={{ minWidth: 200, max: 3 }} gap={3} align="end">
            <TextInput
              label="입금자명 또는 메모"
              placeholder="단원 이름, 거래처, 메모 키워드 입력"
              value={query}
              onChange={(v) => setQuery(v)}
              startIcon={<Search size={15} />}
              hasClear
              size="sm"
            />
            <NumberInput
              label="정확한 금액으로 찾기 (0이면 전체)"
              value={amount}
              onChange={(v) => setAmount(Math.max(0, v))}
              min={0}
              step={1000}
              units="원"
              isIntegerOnly
              size="sm"
            />
            <VStack gap={1}>
              <Text type="label" color="secondary">거래 구분</Text>
              <SegmentedControl
                label="거래 구분"
                value={direction}
                onChange={(v) => setDirection(v as typeof direction)}
                layout="fill"
                size="sm"
              >
                <SegmentedControlItem value="all" label="전체" />
                <SegmentedControlItem value="deposit" label="입금만" />
                <SegmentedControlItem value="withdrawal" label="지출만" />
              </SegmentedControl>
            </VStack>
          </Grid>
        </VStack>
      </Card>

      <Card padding={0} elevation="low">
        <VStack gap={0}>
          <Toolbar
            label="검색 요약"
            size="sm"
            dividers={['bottom']}
            startContent={
              <HStack gap={2} align="center" wrap="wrap">
                <Text weight="semibold">검색 결과</Text>
                <Badge label={`${(data?.count ?? 0).toLocaleString('ko-KR')}건`} variant="neutral" />
              </HStack>
            }
            endContent={
              data && (
                <HStack gap={3} align="center" wrap="wrap">
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    입금 합계 <strong style={{ color: 'var(--color-text-accent)' }}><NumberFlow value={data.total_deposit} locales="ko-KR" suffix="원" /></strong>
                  </Text>
                  <Text type="supporting" color="secondary" hasTabularNumbers>
                    지출 합계 <strong><NumberFlow value={data.total_withdrawal} locales="ko-KR" suffix="원" /></strong>
                  </Text>
                </HStack>
              )
            }
          />

          <Table<RawTxRow>
            data={pageRows}
            columns={columns}
            idKey="tx_id"
            density="compact"
            hasHover
            plugins={{ sort: sortPlugin, pagination: paginationPlugin }}
            emptyState={
              <EmptyState
                title="일치하는 거래내역이 없습니다"
                description="검색어나 금액 조건을 변경해 다시 조회해 보세요."
                isCompact
              />
            }
          />
        </VStack>
      </Card>
    </VStack>
  );
}
