import { useEffect, useMemo, useRef, useState } from 'react';
import { useAutoAnimate } from '@formkit/auto-animate/react';
import { toast } from 'sonner';

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { DateInput } from '@astryxdesign/core/DateInput';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { IconButton } from '@astryxdesign/core/IconButton';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Spinner } from '@astryxdesign/core/Spinner';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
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
import { Token } from '@astryxdesign/core/Token';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { VStack } from '@astryxdesign/core/VStack';
import {
  CalendarRange,
  Check,
  CheckCircle2,
  CloudUpload,
  Download,
  Filter,
  Lock,
  MessageSquareText,
  RotateCcw,
  SlidersHorizontal,
  Unlock,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { api, asIsoDate, fmtKRW } from '../api';
import { KpiCard } from '../components/KpiCard';
import { isSheetsReady, saveSheetsConfig, type SheetsConfig, sheetsSync } from '../engine/sheetsSync';
import { useIsNarrow } from '../hooks';
import { ReviewQueue } from '../components/ReviewQueue';
import type { AppStatePayload, DuesReconcileResponse, MemberStatusRow, WorkState } from '../types';

type PresetId = 'r1' | 'r2' | 'r3' | 'custom';

function clampDate(d: string, minD: string, maxD: string): string {
  if (!minD || !maxD) return d;
  if (d < minD) return minD;
  if (d > maxD) return maxD;
  return d;
}

interface DuesPageProps {
  appState: AppStatePayload;
  onStateChange: (next: AppStatePayload) => void;
  onReviewCountChange?: (count: number) => void;
  sheetsConfig?: SheetsConfig;
  onSheetsConfigChange?: (next: SheetsConfig) => void;
  hasUnsyncedChanges?: boolean;
  onSheetsSynced?: (ws?: WorkState) => void;
}

const CLUB_ACCOUNT = '우리 1005-903-992337 (성균관대 오케스트라)';

export function DuesPage({
  appState,
  onStateChange,
  onReviewCountChange,
  sheetsConfig,
  onSheetsConfigChange,
  hasUnsyncedChanges = false,
  onSheetsSynced,
}: DuesPageProps) {
  const [dmGridRef] = useAutoAnimate();
  const minD = appState.bank.min_date;
  const maxD = appState.bank.max_date;

  const [preset, setPreset] = useState<PresetId>(() =>
    appState.data_mode === 'sample' ? 'r2' : 'r1',
  );
  const [roundName, setRoundName] = useState(
    appState.data_mode === 'sample' ? '2차 연주회비' : '1차 연주회비',
  );
  const [targetAmount, setTargetAmount] = useState(() =>
    appState.data_mode === 'sample' ? 50000 : 70000,
  );
  const [surchargeAmount, setSurchargeAmount] = useState(() =>
    appState.data_mode === 'sample' ? 5000 : 7000,
  );
  const [tolerance, setTolerance] = useState(0);
  const [startDate, setStartDate] = useState(() =>
    appState.data_mode === 'sample' ? clampDate('2026-09-03', minD, maxD) : minD,
  );
  const [endDate, setEndDate] = useState(() =>
    appState.data_mode === 'sample' ? clampDate('2026-09-11', minD, maxD) : maxD,
  );
  const [kwText, setKwText] = useState(appState.default_exclude_keywords.join(', '));
  const [autoHideExt, setAutoHideExt] = useState(true);
  const [excludeOtherRounds, setExcludeOtherRounds] = useState(true);

  const [result, setResult] = useState<DuesReconcileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const isNarrow = useIsNarrow();
  const [statusFilter, setStatusFilter] = useState<'all' | 'unpaid' | 'late' | 'normal_paid' | 'special'>('all');
  const [tableSearch, setTableSearch] = useState('');
  const [newMemberInput, setNewMemberInput] = useState('');
  const [showRemovedPanel, setShowRemovedPanel] = useState(false);
  const manuallyUnlockedRoundsRef = useRef<Set<string>>(new Set());
  const lastSyncedSigByRoundRef = useRef<Record<string, string>>({});
  const syncTimerRef = useRef<number | null>(null);
  const inFlightSyncRef = useRef(false);
  const pendingSyncRef = useRef(false);
  const latestSyncSnapshotRef = useRef<{
    roundName: string;
    targetAmount: number;
    surchargeAmount: number;
    memberStatus: MemberStatusRow[];
    sig: string;
    sheetsConfig: SheetsConfig;
  } | null>(null);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);
  const [tablePage, setTablePage] = useState(1);
  const tablePageSize = 25;

  // DM Reminder state
  const [dmDone, setDmDone] = useState<Record<string, boolean>>({});
  const [deadlineNote, setDeadlineNote] = useState('');
  const [surchargeNote, setSurchargeNote] = useState('');
  const [reminderMsg, setReminderMsg] = useState('');
  const [copiedMsg, setCopiedMsg] = useState(false);

  const syncLedgerRoundAmount = (label: string, amount: number, surcharge: number) => {
    if (appState.data_mode === 'sample') return;
    try {
      const raw = localStorage.getItem('skkuo_ledger_dues_rounds');
      const defaults = [
        { label: '1차 연주회비', amount: 70000, surcharge: 7000 },
        { label: '2차 연주회비', amount: 50000, surcharge: 5000 },
        { label: '3차 연주회비', amount: 54800, surcharge: 5480 },
      ];
      const list: Array<{ label: string; amount: number; surcharge: number }> = raw
        ? JSON.parse(raw)
        : defaults;
      const idx = list.findIndex((item) => item.label === label);
      if (idx >= 0) {
        list[idx] = { label, amount, surcharge };
        localStorage.setItem('skkuo_ledger_dues_rounds', JSON.stringify(list));
      }
    } catch {
      // ignore storage errors
    }
  };

  const handleTargetAmountChange = (v: number) => {
    const clean = Math.max(0, v);
    const nextSur = Math.round(clean * 0.1);
    setTargetAmount(clean);
    setSurchargeAmount(nextSur);
    if (preset === 'r1' || preset === 'r2' || preset === 'r3') {
      syncLedgerRoundAmount(roundName, clean, nextSur);
    }
  };

  // Sync date bounds whenever a new bank dataset is uploaded
  useEffect(() => {
    if (!minD || !maxD) return;
    if (appState.data_mode === 'sample' && preset === 'r2') {
      setStartDate(clampDate('2026-09-03', minD, maxD));
      setEndDate(clampDate('2026-09-11', minD, maxD));
      return;
    }
    setStartDate(minD);
    setEndDate(maxD);
  }, [appState.bank.filename, minD, maxD, appState.data_mode]);

  const applyPreset = (nextPreset: string) => {
    const p = nextPreset as PresetId;
    setPreset(p);
    setStatusFilter('all');
    setTableSearch('');
    setShowRemovedPanel(false);
    setDeadlineNote('');
    setSurchargeNote('');
    const isSample = appState.data_mode === 'sample';
    if (p === 'r1') {
      setRoundName('1차 연주회비');
      setTargetAmount(70000);
      setSurchargeAmount(7000);
      setTolerance(0);
      setStartDate(isSample ? clampDate('2026-07-28', minD, maxD) : minD);
      setEndDate(isSample ? clampDate('2026-08-08', minD, maxD) : maxD);
    } else if (p === 'r2') {
      setRoundName('2차 연주회비');
      setTargetAmount(50000);
      setSurchargeAmount(5000);
      setTolerance(0);
      setStartDate(isSample ? clampDate('2026-09-03', minD, maxD) : minD);
      setEndDate(isSample ? clampDate('2026-09-11', minD, maxD) : maxD);
    } else if (p === 'r3') {
      setRoundName('3차 연주회비');
      setTargetAmount(54800);
      setSurchargeAmount(5480);
      setTolerance(0);
      setStartDate(isSample ? clampDate('2026-09-15', minD, maxD) : minD);
      setEndDate(isSample ? clampDate('2026-09-25', minD, maxD) : maxD);
    } else {
      setRoundName('기타 회비 정산');
      setTargetAmount(50000);
      setSurchargeAmount(5000);
      setTolerance(0);
      setStartDate(minD);
      setEndDate(maxD);
    }
  };

  const excludeKeywords = useMemo(
    () =>
      kwText
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
    [kwText],
  );

  // Trigger reconciliation whenever criteria or work_state changes
  useEffect(() => {
    if (!appState.bank.loaded || !appState.roster.loaded) {
      setResult(null);
      onReviewCountChange?.(0);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setErrorMsg('');

    api
      .reconcileDues({
        round_name: roundName,
        target_amount: targetAmount,
        surcharge_amount: surchargeAmount,
        tolerance,
        start_date: startDate || minD,
        end_date: endDate || maxD,
        exclude_keywords: excludeKeywords,
        auto_hide_non_roster_excluded: autoHideExt,
        exclude_other_rounds: excludeOtherRounds,
      })
      .then((res) => {
        if (!cancelled) {
          setResult(res);
          onReviewCountChange?.(res.summary.review_count);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setResult(null);
          setErrorMsg(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    appState.bank.loaded,
    appState.bank.filename,
    appState.data_mode,
    appState.roster.loaded,
    appState.roster.count,
    appState.roster.members,
    appState.roster.selected_sheet,
    appState.work_state,
    roundName,
    targetAmount,
    surchargeAmount,
    tolerance,
    startDate,
    endDate,
    excludeKeywords,
    autoHideExt,
    excludeOtherRounds,
    minD,
    maxD,
  ]);

  // 전원 완납(미납 0명) 달성 시 해당 차수 명단 자동 고정 (새 명단 업로드 시 이전 차수 보호)
  useEffect(() => {
    if (!result) return;
    const { total_members, unpaid_count } = result.summary;
    if (unpaid_count > 0) {
      manuallyUnlockedRoundsRef.current.delete(roundName);
      return;
    }
    if (
      total_members > 0 &&
      unpaid_count === 0 &&
      !result.roster_locked &&
      !manuallyUnlockedRoundsRef.current.has(roundName)
    ) {
      void api.lockRoundRoster(roundName, result.roster).then((next) => {
        onStateChange(next);
        toast.success(`[${roundName}] 전원 완납으로 명단이 자동 고정되었습니다. (새 명단을 올려도 유지)`);
      });
    }
  }, [appState.data_mode, result, roundName]);

  const flushAutoSync = async () => {
    const snap = latestSyncSnapshotRef.current;
    if (!snap) return;
    if (lastSyncedSigByRoundRef.current[snap.roundName] === snap.sig) {
      pendingSyncRef.current = false;
      return;
    }
    if (inFlightSyncRef.current) {
      pendingSyncRef.current = true;
      return;
    }

    inFlightSyncRef.current = true;
    pendingSyncRef.current = false;
    if (isMountedRef.current) setSyncingSheet(true);
    try {
      const latest = await api.getState();
      const res = await sheetsSync.writeReconciliation(snap.sheetsConfig, {
        sheetName: snap.roundName,
        roundName: snap.roundName,
        isPersonalized: false,
        targetAmount: snap.targetAmount,
        surchargeAmount: snap.surchargeAmount,
        memberStatus: snap.memberStatus,
        workState: latest.work_state,
      });
      lastSyncedSigByRoundRef.current[snap.roundName] = snap.sig;
      if (isMountedRef.current) {
        if (res.syncMeta && onSheetsConfigChange) {
          const updated: SheetsConfig = {
            ...snap.sheetsConfig,
            sheetNames: snap.sheetsConfig.sheetNames.includes(res.sheetName)
              ? snap.sheetsConfig.sheetNames
              : [...snap.sheetsConfig.sheetNames, res.sheetName],
            lastSyncedAt: res.syncMeta.updatedAt,
          };
          saveSheetsConfig(updated);
          onSheetsConfigChange(updated);
        }
        onSheetsSynced?.(latest.work_state);
        toast.success(`구글 시트 '${res.sheetName}' 탭이 앱과 자동 동기화되었습니다.`);
      }
    } catch {
      // 일시 오류 시 미반영 표시 유지
    } finally {
      inFlightSyncRef.current = false;
      if (isMountedRef.current) setSyncingSheet(false);
      // 전송 도중 새 변경이 들어왔다면 최종 스냅샷 1회만 추가 반영
      const nextSnap = latestSyncSnapshotRef.current;
      if (
        pendingSyncRef.current &&
        nextSnap &&
        lastSyncedSigByRoundRef.current[nextSnap.roundName] !== nextSnap.sig
      ) {
        pendingSyncRef.current = false;
        void flushAutoSync();
      }
    }
  };

  // 앱의 정산 표(result)가 바뀌면 마지막 클릭 1.5초 뒤 단일 큐로 딱 1번 자동 동기화
  useEffect(() => {
    if (
      appState.data_mode !== 'real' ||
      !result ||
      loading ||
      !sheetsConfig ||
      !isSheetsReady(sheetsConfig)
    ) {
      return;
    }
    const sig = JSON.stringify([
      roundName,
      targetAmount,
      surchargeAmount,
      result.member_status.map((r) => [r.이름, r.납부여부, r.구분, r.납부금액]),
    ]);
    latestSyncSnapshotRef.current = {
      roundName,
      targetAmount,
      surchargeAmount,
      memberStatus: result.member_status,
      sig,
      sheetsConfig,
    };

    const prevSig = lastSyncedSigByRoundRef.current[roundName];
    if (prevSig === undefined && !hasUnsyncedChanges) {
      lastSyncedSigByRoundRef.current[roundName] = sig;
      return;
    }
    if (prevSig === sig) return;
    if (result.summary.paid_count === 0 && !hasUnsyncedChanges) return;

    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      void flushAutoSync();
    }, 1500);
  }, [hasUnsyncedChanges, appState.data_mode, result, loading, roundName, targetAmount, surchargeAmount]);

  // Build reminder message
  const effectiveSurchargeNote =
    surchargeNote.trim() ||
    (targetAmount > 0
      ? `기한 초과 시 10% 할증 (${fmtKRW(targetAmount + Math.round(targetAmount * 0.1))})`
      : '기한 초과 시 10% 할증');

  useEffect(() => {
    if (!result) return;
    let cancelled = false;
    api
      .buildReminder({
        round_name: roundName,
        target_amount: targetAmount,
        unpaid_members: result.unpaid_members,
        deadline_note: deadlineNote,
        surcharge_note: effectiveSurchargeNote,
        account_note: CLUB_ACCOUNT,
      })
      .then((r) => {
        if (!cancelled) setReminderMsg(r.message);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [result?.unpaid_members, roundName, targetAmount, deadlineNote, effectiveSurchargeNote]);

  const filteredMembers = useMemo(() => {
    const rows = result?.member_status ?? [];
    return rows
      .filter((row) => {
        const isPaid = row.납부여부 === 'o';
        const isLate = isPaid && String(row.구분).includes('할증');
        if (statusFilter === 'unpaid' && isPaid) return false;
        if (statusFilter === 'late' && !isLate) return false;
        if (statusFilter === 'normal_paid' && (!isPaid || isLate)) return false;
        if (statusFilter === 'special') {
          const isSpecialMethod = ['부분일치(노이즈제거)', '분할할증결합', '분할입금합산', '수동연결', '수동조정'].includes(
            String(row.매칭방식),
          );
          if (!isSpecialMethod && !isLate) return false;
        }
        if (tableSearch.trim()) {
          const q = tableSearch.trim();
          const hit =
            String(row.이름).includes(q) ||
            String(row['입금자명(원본)'] ?? row.기재내용 ?? '').includes(q) ||
            String(row.비고).includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .map((row) => {
        const isPaid = row.납부여부 === 'o';
        const isLate = isPaid && String(row.구분).includes('할증');
        // 상태 정렬 키: 0_미납 -> 1_할증완납 -> 2_정상완납
        const _statusSort = !isPaid ? '0_미납' : isLate ? '1_할증완납' : '2_정상완납';
        return { ...row, _statusSort };
      });
  }, [result, statusFilter, tableSearch]);

  const { sortedData, sortConfig } = useTableSortableState<MemberStatusRow>({
    data: filteredMembers,
    defaultSort: [],
  });
  const sortPlugin = useTableSortable<MemberStatusRow>(sortConfig);
  const paginationPlugin = useTablePagination<MemberStatusRow>({
    page: tablePage,
    onPageChange: setTablePage,
    totalItems: sortedData.length,
    pageSize: tablePageSize,
    size: 'sm',
  });
  const pagedMembers = sortedData.slice((tablePage - 1) * tablePageSize, tablePage * tablePageSize);

  useEffect(() => {
    setTablePage(1);
  }, [statusFilter, tableSearch, result]);

  const columns: TableColumn<MemberStatusRow>[] = useMemo(
    () => [
      {
        key: '이름',
        header: '단원명',
        sortable: true,
        width: pixel(92),
        renderCell: (row) => <Text weight="semibold">{row.이름}</Text>,
      },
      {
        key: '_statusSort',
        header: '상태',
        sortable: true,
        width: pixel(156),
        renderCell: (row) => {
          const isPaid = row.납부여부 === 'o';
          const isLate = String(row.구분).includes('할증');
          if (!isPaid) {
            return <Badge label="미납" variant="error" />;
          }
          return (
            <HStack gap={1.5} align="center">
              <StatusDot
                variant={isPaid ? (isLate ? 'warning' : 'success') : 'error'}
                label={isPaid ? '완납' : '미납'}
              />
              <Text type="label" weight={isPaid ? 'medium' : 'semibold'}>
                {row.구분 || (isPaid ? '완납' : '미납')}
              </Text>
            </HStack>
          );
        },
      },
      {
        key: '납부금액',
        header: '납부금액',
        sortable: true,
        align: 'end',
        width: pixel(105),
        renderCell: (row) => (
          <Text weight={row.납부금액 > 0 ? 'semibold' : 'normal'} color={row.납부금액 > 0 ? 'primary' : 'secondary'} hasTabularNumbers>
            {fmtKRW(row.납부금액)}
          </Text>
        ),
      },
      {
        key: '매칭방식',
        header: '매칭 방식',
        sortable: true,
        width: pixel(148),
        renderCell: (row) => {
          if (!row.매칭방식) return <Text color="secondary">-</Text>;
          const m = String(row.매칭방식);
          const color =
            m === '수동연결'
              ? 'purple'
              : m.includes('분할')
                ? 'blue'
                : m.includes('노이즈')
                  ? 'orange'
                  : 'green';
          return <Token label={m} color={color} size="sm" />;
        },
      },
      {
        key: '입금일시',
        header: '입금일시',
        sortable: true,
        width: pixel(150),
        renderCell: (row) => (
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {row.입금일시 || '-'}
          </Text>
        ),
      },
      {
        key: '기재내용',
        header: '은행 기재내용',
        renderCell: (row) => <Text type="supporting">{String(row['입금자명(원본)'] || row.기재내용 || '-')}</Text>,
      },
      {
        key: '비고',
        header: '비고',
        renderCell: (row) => (
          <Text type="supporting" color="secondary">
            {row.비고 || ''}
          </Text>
        ),
      },
      {
        key: '_override',
        header: '조정 · 제외',
        width: pixel(132),
        align: 'end',
        renderCell: (row) => {
          const ovKey = `${roundName}::${row.이름}`;
          const curOv = appState.work_state.dues_member_overrides?.[ovKey];
          const isPaid = row.납부여부 === 'o';
          const removeBtn = (
            <IconButton
              label={`${row.이름} 명단에서 제외`}
              tooltip={`${roundName} 명단에서만 삭제`}
              icon={<UserMinus size={14} />}
              variant="ghost"
              size="sm"
              onClick={async () => {
                const next = await api.removeRosterMember(row.이름, roundName);
                onStateChange(next);
                toast.info(`'${row.이름}'을(를) [${roundName}] 명단에서 제외했습니다. (다른 차수 유지)`, {
                  action: {
                    label: '되돌리기',
                    onClick: async () => {
                      onStateChange(await api.addRosterMembers(row.이름, roundName));
                    },
                  },
                });
              }}
            />
          );

          if (curOv) {
            return (
              <HStack gap={1} justify="end" align="center">
                <Button
                  label="복원"
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    const prevOv = curOv;
                    const next = await api.setMemberOverride('dues', ovKey, null);
                    onStateChange(next);
                    toast.info(`${row.이름} 단원 수동 조정을 되돌렸습니다.`, {
                      action: {
                        label: '다시 적용',
                        onClick: async () => {
                          onStateChange(await api.setMemberOverride('dues', ovKey, prevOv));
                        },
                      },
                    });
                  }}
                />
                {removeBtn}
              </HStack>
            );
          }

          return (
            <HStack gap={1} justify="end" align="center">
              <Button
                label={isPaid ? '미납' : '완납'}
                variant={isPaid ? 'ghost' : 'secondary'}
                size="sm"
                onClick={async () => {
                  const nextStatus = isPaid ? 'unpaid' : 'paid';
                  const next = await api.setMemberOverride('dues', ovKey, nextStatus);
                  onStateChange(next);
                  toast.success(
                    `${row.이름} 단원을 ${nextStatus === 'paid' ? '수동 완납' : '미납'} 처리했습니다.`,
                    {
                      action: {
                        label: '되돌리기',
                        onClick: async () => {
                          onStateChange(await api.setMemberOverride('dues', ovKey, null));
                        },
                      },
                    },
                  );
                }}
              />
              {removeBtn}
            </HStack>
          );
        },
      },
    ],
    [roundName, appState.work_state.dues_member_overrides],
  );

  const handleManualLink = async (txId: number, member: string, amount: number) => {
    const next = await api.manualLink('dues', txId, member, amount, roundName);
    onStateChange(next);
    toast.success(`[${roundName}] ${member} 단원 완납 반영 (${fmtKRW(amount)})`, {
      action: {
        label: '되돌리기',
        onClick: async () => {
          const undone = await api.undoWork('dues', txId, roundName);
          onStateChange(undone);
          toast.info(`${member} 단원 완납 반영을 취소했습니다.`);
        },
      },
    });
  };

  const handleIgnore = async (txId: number) => {
    const next = await api.ignoreTx('dues', [txId], roundName);
    onStateChange(next);
    toast.info(`[${roundName}] 해당 입금을 회비 대조에서 제외했습니다.`, {
      action: {
        label: '되돌리기',
        onClick: async () => {
          const undone = await api.undoWork('dues', txId, roundName);
          onStateChange(undone);
          toast.info('제외 처리를 되돌렸습니다.');
        },
      },
    });
  };

  const handleBulkIgnore = async (txIds: number[]) => {
    const next = await api.ignoreTx('dues', txIds, roundName);
    onStateChange(next);
    toast.info(`[${roundName}] 외부·후원 추정 ${txIds.length}건을 일괄 회비 제외했습니다.`, {
      action: {
        label: '모두 되돌리기',
        onClick: async () => {
          let latest = next;
          for (const id of txIds) {
            latest = await api.undoWork('dues', id, roundName);
          }
          onStateChange(latest);
          toast.info(`${txIds.length}건 일괄 제외를 취소했습니다.`);
        },
      },
    });
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await api.exportDues({
        round_name: roundName,
        target_amount: targetAmount,
        surcharge_amount: surchargeAmount,
        tolerance,
        start_date: startDate || minD,
        end_date: endDate || maxD,
        exclude_keywords: excludeKeywords,
        auto_hide_non_roster_excluded: autoHideExt,
        exclude_other_rounds: excludeOtherRounds,
      });
      toast.success(`${roundName}_정산결과.xlsx 저장을 시작했습니다.`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  if (!appState.roster.loaded) {
    return (
      <Card padding={6}>
        <EmptyState
          icon={<Users size={32} />}
          title="단원 명단을 먼저 불러와 주세요"
          description="왼쪽 사이드바에서 단원 명단 엑셀(.xlsx)을 업로드하거나 단원 이름을 직접 붙여넣으면 즉시 입금 대조가 시작됩니다."
        />
      </Card>
    );
  }

  const s = result?.summary;
  const paidRate = s && s.total_members > 0 ? (s.paid_count / s.total_members) * 100 : 0;

  return (
    <VStack gap={5}>
      {/* 정산 기준 카드 */}
      <Card padding={4} elevation="low">
        <VStack gap={3}>
          <HStack justify="between" align="center" wrap="wrap" gap={2}>
            <HStack gap={2} align="center" wrap="wrap">
              <Heading level={3} style={{ letterSpacing: '-0.018em' }}>정산 기준</Heading>
              {isNarrow ? (
                <Selector
                  label="정산 프리셋"
                  isLabelHidden
                  value={preset}
                  onChange={(v) => v && applyPreset(v)}
                  size="sm"
                  options={[
                    { value: 'r1', label: '1차 연주회비' },
                    { value: 'r2', label: '2차 연주회비' },
                    { value: 'r3', label: '3차 연주회비' },
                    { value: 'custom', label: '기타(직접 입력)' },
                  ]}
                />
              ) : (
              <SegmentedControl
                label="정산 프리셋"
                value={preset}
                onChange={applyPreset}
                size="sm"
              >
                <SegmentedControlItem value="r1" label="1차 연주회비" />
                <SegmentedControlItem value="r2" label="2차 연주회비" />
                <SegmentedControlItem value="r3" label="3차 연주회비" />
                <SegmentedControlItem value="custom" label="기타(직접 입력)" />
              </SegmentedControl>
              )}
            </HStack>

            <HStack gap={2} align="center" wrap="wrap">
              {loading && <Spinner size="sm" />}
              {sheetsConfig && isSheetsReady(sheetsConfig) && (
                <Button
                  label={hasUnsyncedChanges ? '구글 시트에 반영 · 미반영' : '구글 시트에 반영'}
                  variant={hasUnsyncedChanges ? 'primary' : 'secondary'}
                  size="sm"
                  icon={<CloudUpload size={15} />}
                  isLoading={syncingSheet}
                  isDisabled={!result || loading || appState.data_mode === 'sample'}
                  tooltip={
                    appState.data_mode === 'sample'
                      ? '샘플 체험 모드에서는 실제 구글 시트에 반영할 수 없습니다.'
                      : hasUnsyncedChanges
                        ? '아직 구글 시트에 저장되지 않은 변경 사항이 있습니다. 작업 후 눌러주세요.'
                        : undefined
                  }
                  onClick={async () => {
                    if (!result || !sheetsConfig || appState.data_mode === 'sample') return;
                    setSyncingSheet(true);
                    try {
                      const latest = await api.getState();
                      const res = await sheetsSync.writeReconciliation(sheetsConfig, {
                        sheetName: roundName,
                        roundName,
                        isPersonalized: false,
                        targetAmount,
                        surchargeAmount,
                        memberStatus: result.member_status,
                        workState: latest.work_state,
                      });
                      if (res.syncMeta && onSheetsConfigChange) {
                        const updated: SheetsConfig = {
                          ...sheetsConfig,
                          sheetNames: sheetsConfig.sheetNames.includes(res.sheetName)
                            ? sheetsConfig.sheetNames
                            : [...sheetsConfig.sheetNames, res.sheetName],
                          lastSyncedAt: res.syncMeta.updatedAt,
                        };
                        saveSheetsConfig(updated);
                        onSheetsConfigChange(updated);
                      }
                      onSheetsSynced?.(latest.work_state);
                      toast.success(`구글 시트 '${res.sheetName}' 탭에 ${res.rowCount}명 결과를 반영했습니다.`);
                    } catch (err) {
                      toast.error((err as Error).message);
                    } finally {
                      setSyncingSheet(false);
                    }
                  }}
                />
              )}
              <Button
                label={`${roundName} 엑셀 저장`}
                variant="primary"
                size="sm"
                icon={<Download size={15} />}
                isLoading={exporting}
                isDisabled={!result || loading}
                onClick={handleExport}
              />
            </HStack>
          </HStack>

          <Collapsible
            defaultIsOpen={false}
            trigger={
              <HStack gap={1.5} align="center" wrap="wrap">
                <SlidersHorizontal size={14} />
                <Text type="label" weight="semibold" hasTabularNumbers>
                  {roundName} · 기준 {fmtKRW(targetAmount)} · {startDate.slice(5)} ~ {endDate.slice(5)}
                </Text>
                {(result?.excluded_other_round_count ?? 0) > 0 && (
                  <Token
                    label={`타 차수 처리 ${result!.excluded_other_round_count}건 제외`}
                    color="teal"
                    size="sm"
                  />
                )}
                <Text type="supporting" color="secondary">
                  (금액·기간·필터 상세 설정)
                </Text>
              </HStack>
            }
          >
            <VStack gap={3} paddingBlockStart={3}>
              <Grid columns={{ minWidth: 160, max: 6 }} gap={3}>
                <TextInput
                  label="정산 항목명"
                  value={roundName}
                  onChange={(v) => setRoundName(v)}
                  size="sm"
                />
                <NumberInput
                  label="기준 금액"
                  value={targetAmount}
                  onChange={handleTargetAmountChange}
                  min={0}
                  step={1000}
                  units="원"
                  isIntegerOnly
                  size="sm"
                />
                <NumberInput
                  label="할증 금액 (기본 10%)"
                  value={surchargeAmount}
                  onChange={(v) => {
                    const clean = Math.max(0, v);
                    setSurchargeAmount(clean);
                    if (preset === 'r1' || preset === 'r2' || preset === 'r3') {
                      syncLedgerRoundAmount(roundName, targetAmount, clean);
                    }
                  }}
                  min={0}
                  step={100}
                  units="원"
                  isIntegerOnly
                  size="sm"
                />
                <NumberInput
                  label="반올림 허용"
                  value={tolerance}
                  onChange={(v) => setTolerance(Math.max(0, v))}
                  min={0}
                  step={100}
                  units="원"
                  isIntegerOnly
                  size="sm"
                  labelTooltip="100원·1,000원 단위로 올려 보낸 차액을 허용할 때 사용합니다. 연주회비는 0원을 권장합니다."
                />
                <DateInput
                  label="시작일"
                  value={asIsoDate(startDate)}
                  onChange={(v) => v && setStartDate(v)}
                  min={asIsoDate(minD)}
                  max={asIsoDate(maxD)}
                  format="system_date"
                  size="sm"
                />
                <DateInput
                  label="종료일"
                  value={asIsoDate(endDate)}
                  onChange={(v) => v && setEndDate(v)}
                  min={asIsoDate(minD)}
                  max={asIsoDate(maxD)}
                  format="system_date"
                  size="sm"
                />
              </Grid>

              {result && result.clusters.length > 0 && (
                <HStack gap={2} align="center" wrap="wrap">
                  <HStack gap={1} align="center">
                    <CalendarRange size={14} />
                    <Text type="supporting" color="secondary" weight="medium">
                      입금 집중 기간 자동 감지:
                    </Text>
                  </HStack>
                  {result.clusters.slice(0, 5).map((cl) => {
                    const isActive = startDate === cl.start && endDate === cl.end;
                    return (
                      <Token
                        key={`${cl.start}_${cl.end}`}
                        label={cl.label}
                        color={isActive ? 'green' : 'default'}
                        size="sm"
                        onClick={() => {
                          setStartDate(cl.start);
                          setEndDate(cl.end);
                          toast.info(`입금 인정 기간을 ${cl.start} ~ ${cl.end}로 적용했습니다.`);
                        }}
                      />
                    );
                  })}
                </HStack>
              )}

              <Divider />

              <VStack gap={2}>
                <TextInput
                  label="제외 키워드 (쉼표 구분)"
                  description="기재내용이나 메모에 아래 키워드가 감지되면 자동 확정하지 않고 검토함으로 분리합니다."
                  value={kwText}
                  onChange={(v) => setKwText(v)}
                  size="sm"
                />
                <Switch
                  label="명단에 없고 제외 키워드('후원', '뮤캠' 등)가 포함된 외부 거래는 검토함에서 숨김"
                  value={autoHideExt}
                  onChange={(checked) => setAutoHideExt(checked)}
                  size="sm"
                />
                <Switch
                  label="다른 차수에서 이미 완납 처리된 입금 내역은 자동 제외 (1+2차 합산 등 일부 인정 건은 유지)"
                  value={excludeOtherRounds}
                  onChange={(checked) => setExcludeOtherRounds(checked)}
                  size="sm"
                />
              </VStack>
            </VStack>
          </Collapsible>
        </VStack>
      </Card>

      {errorMsg && <Banner status="error" title="대조 중 오류 발생" description={errorMsg} />}

      {/* KPI 5단 스트립 */}
      {s && (
        <Grid columns={{ minWidth: 145, max: 5 }} gap={3}>
          <KpiCard
            label="대상 인원"
            value={`${s.total_members}명`}
            numericValue={s.total_members}
            suffix="명"
            subtext={`기간 ${startDate.slice(5)} ~ ${endDate.slice(5)}`}
          />
          <KpiCard
            label="완납"
            value={`${s.paid_count}명`}
            numericValue={s.paid_count}
            suffix="명"
            accent="success"
            subtext={`납부율 ${paidRate.toFixed(1)}%`}
            progress={{ value: s.paid_count, max: s.total_members, label: '납부율', variant: 'success' }}
          />
          <KpiCard
            label="미납"
            value={`${s.unpaid_count}명`}
            numericValue={s.unpaid_count}
            suffix="명"
            accent={s.unpaid_count > 0 ? 'error' : 'success'}
            subtext={s.unpaid_count > 0 ? '클릭하면 미납자만 보기 · 개인톡 안내 대상' : '전원 완납 완료'}
            onClick={() => {
              setStatusFilter('unpaid');
              setTimeout(() => scrollToId('dues-table'), 50);
            }}
          />
          <KpiCard
            label="확인 필요"
            value={`${s.review_count}건`}
            numericValue={s.review_count}
            suffix="건"
            accent={s.review_count > 0 ? 'warning' : 'default'}
            subtext={s.review_count > 0 ? '클릭하면 검토함으로 이동 · 예외·합산 입금' : '예외 없음'}
            onClick={s.review_count > 0 ? () => scrollToId('dues-review') : undefined}
          />
          <KpiCard
            label="총 수납액"
            value={fmtKRW(s.collected_amount)}
            numericValue={s.collected_amount}
            suffix="원"
            accent="accent"
            featured
            isWide={isNarrow}
            subtext={`할증 ${s.late_count}명 · 분할 ${s.split_count}명`}
          />
        </Grid>
      )}

      {/* 2단 우선순위 검토함 */}
      {result && result.review_tx.length > 0 && (
        <VStack id="dues-review">
        <ReviewQueue
          contextKey={`${roundName}__${targetAmount}__${surchargeAmount}`}
          reviewRows={result.review_tx}
          unpaidMembers={result.unpaid_members}
          allMembers={result.roster}
          defaultRecognizedAmount={(_m, amt) =>
            amt > targetAmount + surchargeAmount ? targetAmount : amt
          }
          ignoreLabel="회비 제외"
          amountLabel="회비 인정액"
          onConfirmLink={handleManualLink}
          onIgnore={handleIgnore}
          onBulkIgnore={handleBulkIgnore}
        />
        </VStack>
      )}

      {/* 단원별 납부 현황 테이블 */}
      {result && (
        <VStack id="dues-table">
        <Card padding={0} elevation="low">
          <VStack gap={0}>
            <Toolbar
              label="단원 납부 현황 필터"
              size="sm"
              dividers={['bottom']}
              startContent={
                <HStack gap={2} align="center" wrap="wrap">
                  <Heading level={3} style={{ letterSpacing: '-0.018em' }}>단원별 납부 현황</Heading>
                  <Badge label={`${filteredMembers.length}명`} variant="neutral" />
                  <Button
                    label={result.roster_locked ? '명단 고정됨' : '명단 고정'}
                    variant={result.roster_locked ? 'secondary' : 'ghost'}
                    size="sm"
                    icon={result.roster_locked ? <Lock size={13} /> : <Unlock size={13} />}
                    tooltip={
                      result.roster_locked
                        ? `[${roundName}] 명단이 스냅샷 고정되어 있습니다. 클릭하면 해제하고 최신 명단을 따릅니다.`
                        : `현재 [${roundName}] 명단을 고정합니다. 나중에 새 단원 명단을 올려도 이 차수 명단은 바뀌지 않습니다.`
                    }
                    onClick={async () => {
                      if (result.roster_locked) {
                        manuallyUnlockedRoundsRef.current.add(roundName);
                        const next = await api.unlockRoundRoster(roundName);
                        onStateChange(next);
                        toast.info(`[${roundName}] 명단 고정을 해제했습니다. (최신 명단 반영)`);
                      } else {
                        manuallyUnlockedRoundsRef.current.delete(roundName);
                        const next = await api.lockRoundRoster(roundName, result.roster);
                        onStateChange(next);
                        toast.success(`[${roundName}] 명단(${result.roster.length}명)을 고정했습니다. 새 명단을 올려도 유지됩니다.`);
                      }
                    }}
                  />
                  {(result.removed_members?.length ?? 0) > 0 && (
                    <Button
                      label={`제외 인원 (${result.removed_members!.length}명)`}
                      variant={showRemovedPanel ? 'secondary' : 'ghost'}
                      size="sm"
                      icon={<RotateCcw size={13} />}
                      onClick={() => setShowRemovedPanel((v) => !v)}
                    />
                  )}
                  <SegmentedControl
                    label="납부 상태 필터"
                    value={statusFilter}
                    onChange={(v) => setStatusFilter(v as typeof statusFilter)}
                    size="sm"
                  >
                    <SegmentedControlItem value="all" label="전체" />
                    <SegmentedControlItem value="unpaid" label={`미납 (${s?.unpaid_count ?? 0})`} />
                    <SegmentedControlItem value="late" label={`할증완납 (${s?.late_count ?? 0})`} />
                    <SegmentedControlItem
                      value="normal_paid"
                      label={`정상완납 (${Math.max(0, (s?.paid_count ?? 0) - (s?.late_count ?? 0))})`}
                    />
                    <SegmentedControlItem value="special" label="특수 매칭" />
                  </SegmentedControl>
                </HStack>
              }
              endContent={
                <HStack gap={2} align="center" wrap="wrap">
                  <HStack gap={1} align="center">
                    <TextInput
                      label="단원 수기 추가"
                      isLabelHidden
                      placeholder="단원 추가 (쉼표 구분)"
                      value={newMemberInput}
                      onChange={(v) => setNewMemberInput(v)}
                      size="sm"
                      width={165}
                    />
                    <Button
                      label="추가"
                      variant="secondary"
                      size="sm"
                      icon={<UserPlus size={14} />}
                      isDisabled={!newMemberInput.trim()}
                      onClick={async () => {
                        const raw = newMemberInput.trim();
                        if (!raw) return;
                        const next = await api.addRosterMembers(raw, roundName);
                        onStateChange(next);
                        setNewMemberInput('');
                        toast.success(`[${roundName}] 명단에 추가했습니다. (다른 차수에는 영향 없음)`);
                      }}
                    />
                  </HStack>
                  <TextInput
                    label="단원 검색"
                    isLabelHidden
                    placeholder="이름·기재내용 검색..."
                    value={tableSearch}
                    onChange={(v) => setTableSearch(v)}
                    startIcon={<Filter size={14} />}
                    hasClear
                    size="sm"
                    width={195}
                  />
                </HStack>
              }
            />

            {showRemovedPanel && (result.removed_members?.length ?? 0) > 0 && (
              <HStack
                gap={2}
                align="center"
                wrap="wrap"
                paddingInline={4}
                paddingBlock={2}
                style={{
                  borderBottom: '1px solid var(--color-border)',
                  background: 'var(--color-background-muted)',
                }}
              >
                <Text type="supporting" weight="semibold" color="secondary">
                  [{roundName}] 제외된 인원 (클릭 시 복원):
                </Text>
                {result.removed_members!.map((name) => (
                  <Token
                    key={name}
                    label={`${name} ↺`}
                    color="orange"
                    size="sm"
                    onClick={async () => {
                      const next = await api.addRosterMembers(name, roundName);
                      onStateChange(next);
                      toast.success(`'${name}' 단원을 [${roundName}] 명단에 복원했습니다.`);
                    }}
                  />
                ))}
              </HStack>
            )}

            <Table<MemberStatusRow>
              data={pagedMembers}
              columns={columns}
              idKey="이름"
              density="compact"
              hasHover
              plugins={{ sort: sortPlugin, pagination: paginationPlugin }}
              emptyState={
                <EmptyState
                  title="조건에 맞는 단원이 없습니다"
                  description="필터나 검색어를 초기화해 전체 단원을 확인하세요."
                  isCompact
                />
              }
            />
          </VStack>
        </Card>
        </VStack>
      )}

      {/* 하단: 미납자 개인톡 안내문 (필요 시 펼치기 — 중복 엑셀 카드 제거로 단일 Primary CTA 유지) */}
      {result && (
        <Card padding={4} elevation="low">
          <Collapsible
            defaultIsOpen={false}
            trigger={
              <HStack justify="between" align="center" width="100%" gap={2} wrap="wrap">
                <HStack gap={2} align="center">
                  <MessageSquareText size={17} />
                  <Heading level={3} style={{ letterSpacing: '-0.018em' }}>미납자 1:1 개인톡 안내문</Heading>
                  <Badge
                    label={
                      result.unpaid_members.length > 0
                        ? `발송 ${result.unpaid_members.filter((n) => dmDone[`${roundName}__${n}`]).length}/${result.unpaid_members.length}명`
                        : '전원 완납'
                    }
                    variant={result.unpaid_members.length > 0 ? 'warning' : 'success'}
                  />
                </HStack>
                <Text type="supporting" color="secondary">
                  클릭해 안내문 복사 · 발송 체크
                </Text>
              </HStack>
            }
          >
            <VStack gap={3} paddingBlockStart={3}>
              <Divider />
              {result.unpaid_members.length > 0 ? (
                <VStack gap={2}>
                  <Text type="supporting" color="secondary">
                    개인톡을 발송한 단원을 체크해 진행 상황을 관리하세요.
                  </Text>
                  <div ref={dmGridRef}>
                    <Grid columns={{ minWidth: 96, max: 6 }} gap={1.5}>
                      {result.unpaid_members.map((name) => {
                        const key = `${roundName}__${name}`;
                        return (
                          <CheckboxInput
                            key={key}
                            label={name}
                            value={Boolean(dmDone[key])}
                            onChange={(checked) => setDmDone((prev) => ({ ...prev, [key]: checked }))}
                            size="sm"
                          />
                        );
                      })}
                    </Grid>
                  </div>
                </VStack>
              ) : (
                <HStack gap={1.5} align="center">
                  <CheckCircle2 size={16} />
                  <Text color="accent" weight="medium">
                    미납 단원이 없습니다. 전원 완납되었습니다.
                  </Text>
                </HStack>
              )}

              <Grid columns={{ minWidth: 180, max: 2 }} gap={2}>
                <TextInput
                  label="마감 기한 (선택)"
                  placeholder="예: 9월 18일(금)까지"
                  value={deadlineNote}
                  onChange={(v) => setDeadlineNote(v)}
                  size="sm"
                />
                <TextInput
                  label="할증 안내 (자동 10%)"
                  placeholder={effectiveSurchargeNote}
                  value={surchargeNote}
                  onChange={(v) => setSurchargeNote(v)}
                  size="sm"
                />
              </Grid>

              <HStack justify="end">
                <Button
                  label={copiedMsg ? '안내문 복사됨 ✓' : '안내문 복사'}
                  variant="secondary"
                  size="sm"
                  icon={copiedMsg ? <Check size={14} /> : <MessageSquareText size={14} />}
                  isDisabled={!reminderMsg}
                  onClick={() => {
                    navigator.clipboard
                      .writeText(reminderMsg)
                      .then(() => {
                        setCopiedMsg(true);
                        setTimeout(() => setCopiedMsg(false), 1800);
                        toast.success('개인톡 안내문을 클립보드에 복사했습니다.');
                      });
                  }}
                />
              </HStack>
              <CodeBlock
                code={reminderMsg || '안내문을 생성하는 중...'}
                title="복붙용 안내 문구"
                language="plaintext"
                hasLanguageLabel={false}
                hasCopyButton={false}
                isWrapped
                width="100%"
                onCopy={() => toast.success('개인톡 안내문을 클립보드에 복사했습니다.')}
              />
            </VStack>
          </Collapsible>
        </Card>
      )}
    </VStack>
  );
}

