import { useEffect } from 'react';
import { toast } from 'sonner';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { VStack } from '@astryxdesign/core/VStack';
import { History, RotateCcw, X } from 'lucide-react';
import { api, fmtKRW } from '../api';
import type { AppStatePayload } from '../types';

interface ManualHistoryModalProps {
  open: boolean;
  colorMode: 'light' | 'dark';
  appState: AppStatePayload;
  onClose: () => void;
  onStateChange: (next: AppStatePayload) => void;
}

interface ParsedTxKey {
  dateShort: string;
  depositor: string;
  amount: number;
  raw: string;
}

function parseTxKeyLabel(txKey: string): ParsedTxKey {
  const clean = txKey.replace(/#\d+$/, '');
  const parts = clean.split('|');
  if (parts.length >= 4) {
    const dt = parts[0] || '';
    const dateShort = dt.length >= 16 ? dt.slice(5, 16) : dt;
    const depositor = parts[1] || '(미상)';
    const dep = Number(parts[2] || 0);
    const wd = Number(parts[3] || 0);
    return {
      dateShort,
      depositor,
      amount: dep > 0 ? dep : wd,
      raw: txKey,
    };
  }
  return {
    dateShort: '',
    depositor: `거래 #${txKey}`,
    amount: 0,
    raw: txKey,
  };
}

interface ManualEntryItem {
  id: string;
  section: string;
  badge: string;
  badgeColor: 'teal' | 'orange' | 'purple' | 'blue' | 'gray' | 'green';
  title: string;
  detail: string;
  onUndo: () => Promise<void>;
}

export function ManualHistoryModal({
  open,
  colorMode,
  appState,
  onClose,
  onStateChange,
}: ManualHistoryModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const ws = appState.work_state;
  const items: ManualEntryItem[] = [];

  // 1. 연주회비 차수별 수동 연결
  for (const [roundName, linkMap] of Object.entries(ws.manual_links_by_round ?? {})) {
    for (const [txKey, entry] of Object.entries(linkMap ?? {})) {
      const info = parseTxKeyLabel(txKey);
      const amtText = entry.amount !== null ? fmtKRW(entry.amount) : fmtKRW(info.amount);
      items.push({
        id: `dlink_${roundName}_${txKey}`,
        section: '연주회비 수동 연결',
        badge: roundName,
        badgeColor: 'teal',
        title: `${info.depositor} → ${entry.member} 완납 (${amtText})`,
        detail: info.dateShort ? `입금일시 ${info.dateShort} · 원금 ${fmtKRW(info.amount)}` : '',
        onUndo: async () => {
          onStateChange(await api.undoByTxKey('dues', txKey, roundName));
          toast.info(`[${roundName}] ${entry.member} 수동 연결을 되돌렸습니다.`);
        },
      });
    }
  }

  // 2. 연주회비 차수별 회비 제외
  for (const [roundName, keys] of Object.entries(ws.ignored_tx_by_round ?? {})) {
    for (const txKey of keys ?? []) {
      const info = parseTxKeyLabel(txKey);
      items.push({
        id: `dign_${roundName}_${txKey}`,
        section: '연주회비 제외 처리',
        badge: roundName,
        badgeColor: 'orange',
        title: `${info.depositor} (${fmtKRW(info.amount)}) 회비 제외`,
        detail: info.dateShort ? `입금일시 ${info.dateShort}` : '',
        onUndo: async () => {
          onStateChange(await api.undoByTxKey('dues', txKey, roundName));
          toast.info(`[${roundName}] ${info.depositor} 제외 처리를 되돌렸습니다.`);
        },
      });
    }
  }

  // 3. 단원 강제 완납·미납 조정 (연주회비 + 뮤캠)
  for (const [ovKey, status] of Object.entries(ws.dues_member_overrides ?? {})) {
    const [roundName, member] = ovKey.includes('::') ? ovKey.split('::') : ['연주회비', ovKey];
    items.push({
      id: `dov_${ovKey}`,
      section: '단원 완납·미납 강제 조정',
      badge: roundName,
      badgeColor: status === 'paid' ? 'green' : 'orange',
      title: `${member} → ${status === 'paid' ? '수동 완납' : '수동 미납'}`,
      detail: '단원 표에서 직접 상태 변경',
      onUndo: async () => {
        onStateChange(await api.setMemberOverride('dues', ovKey, null));
        toast.info(`[${roundName}] ${member} 수동 조정을 되돌렸습니다.`);
      },
    });
  }
  for (const [member, status] of Object.entries(ws.mc_member_overrides ?? {})) {
    items.push({
      id: `mcov_${member}`,
      section: '단원 완납·미납 강제 조정',
      badge: '뮤직캠프',
      badgeColor: status === 'paid' ? 'green' : 'orange',
      title: `${member} → ${status === 'paid' ? '수동 완납' : '수동 미납'}`,
      detail: '뮤직캠프 표에서 직접 상태 변경',
      onUndo: async () => {
        onStateChange(await api.setMemberOverride('mc', member, null));
        toast.info(`[뮤직캠프] ${member} 수동 조정을 되돌렸습니다.`);
      },
    });
  }

  // 4. 차수별 명단 추가·제외·고정
  for (const [roundName, names] of Object.entries(ws.roster_added_by_round ?? {})) {
    for (const name of names ?? []) {
      items.push({
        id: `radd_${roundName}_${name}`,
        section: '차수별 명단 편집 · 고정',
        badge: roundName,
        badgeColor: 'blue',
        title: `${name} — 명단 수기 추가`,
        detail: `${roundName} 정산 대상에 포함됨`,
        onUndo: async () => {
          onStateChange(await api.removeRosterMember(name, roundName));
          toast.info(`[${roundName}] ${name} 수기 추가를 취소했습니다.`);
        },
      });
    }
  }
  for (const [roundName, names] of Object.entries(ws.roster_removed_by_round ?? {})) {
    for (const name of names ?? []) {
      items.push({
        id: `rrem_${roundName}_${name}`,
        section: '차수별 명단 편집 · 고정',
        badge: roundName,
        badgeColor: 'orange',
        title: `${name} — 명단에서 제외`,
        detail: `${roundName} 정산 대상에서 제외됨`,
        onUndo: async () => {
          onStateChange(await api.addRosterMembers(name, roundName));
          toast.info(`[${roundName}] ${name} 단원을 명단에 복원했습니다.`);
        },
      });
    }
  }
  for (const [roundName, members] of Object.entries(ws.roster_snapshot_by_round ?? {})) {
    items.push({
      id: `rsnap_${roundName}`,
      section: '차수별 명단 편집 · 고정',
      badge: roundName,
      badgeColor: 'purple',
      title: `명단 스냅샷 고정 (${members.length}명)`,
      detail: '새 명단 엑셀을 올려도 이 차수 명단은 유지됩니다',
      onUndo: async () => {
        onStateChange(await api.unlockRoundRoster(roundName));
        toast.info(`[${roundName}] 명단 고정을 해제했습니다.`);
      },
    });
  }

  // 5. 뮤직캠프 수동 연결·제외
  for (const [txKey, entry] of Object.entries(ws.mc_manual_links ?? {})) {
    const info = parseTxKeyLabel(txKey);
    items.push({
      id: `mclink_${txKey}`,
      section: '뮤직캠프 수동 연결 · 제외',
      badge: '뮤직캠프',
      badgeColor: 'teal',
      title: `${info.depositor} → ${entry.member} 완납 (${fmtKRW(entry.amount ?? info.amount)})`,
      detail: info.dateShort ? `입금일시 ${info.dateShort}` : '',
      onUndo: async () => {
        onStateChange(await api.undoByTxKey('mc', txKey));
        toast.info(`[뮤직캠프] ${entry.member} 수동 연결을 되돌렸습니다.`);
      },
    });
  }
  for (const txKey of ws.mc_ignored_tx_keys ?? []) {
    const info = parseTxKeyLabel(txKey);
    items.push({
      id: `mcign_${txKey}`,
      section: '뮤직캠프 수동 연결 · 제외',
      badge: '뮤직캠프',
      badgeColor: 'orange',
      title: `${info.depositor} (${fmtKRW(info.amount)}) 뮤캠 제외`,
      detail: info.dateShort ? `입금일시 ${info.dateShort}` : '',
      onUndo: async () => {
        onStateChange(await api.undoByTxKey('mc', txKey));
        toast.info(`[뮤직캠프] ${info.depositor} 제외 처리를 되돌렸습니다.`);
      },
    });
  }

  // 6. 결산 카테고리 수동 변경
  for (const [txKey, cat] of Object.entries(ws.expense_cat_overrides ?? {})) {
    const info = parseTxKeyLabel(txKey);
    items.push({
      id: `expcat_${txKey}`,
      section: '수입·지출 카테고리 변경',
      badge: '지출',
      badgeColor: 'gray',
      title: `${info.depositor} (${fmtKRW(info.amount)}) → ${cat}`,
      detail: info.dateShort ? `거래일시 ${info.dateShort}` : '',
      onUndo: async () => {
        onStateChange(await api.clearCategoryOverrideByKey('expense', txKey));
        toast.info(`${info.depositor} 지출 카테고리를 자동 분류로 복원했습니다.`);
      },
    });
  }
  for (const [txKey, cat] of Object.entries(ws.income_cat_overrides ?? {})) {
    const info = parseTxKeyLabel(txKey);
    items.push({
      id: `inccat_${txKey}`,
      section: '수입·지출 카테고리 변경',
      badge: '수입',
      badgeColor: 'blue',
      title: `${info.depositor} (${fmtKRW(info.amount)}) → ${cat}`,
      detail: info.dateShort ? `거래일시 ${info.dateShort}` : '',
      onUndo: async () => {
        onStateChange(await api.clearCategoryOverrideByKey('income', txKey));
        toast.info(`${info.depositor} 수입 카테고리를 자동 분류로 복원했습니다.`);
      },
    });
  }

  // 섹션별 그룹핑
  const grouped = new Map<string, ManualEntryItem[]>();
  for (const it of items) {
    const list = grouped.get(it.section) ?? [];
    list.push(it);
    grouped.set(it.section, list);
  }

  const isDark = colorMode === 'dark';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="수동 변경 내역 모음"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: isDark ? 'rgba(0, 0, 0, 0.65)' : 'rgba(15, 23, 42, 0.45)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 640,
          maxHeight: '82vh',
          display: 'flex',
          flexDirection: 'column',
          borderRadius: 16,
          background: isDark ? 'var(--color-background-popover, #182321)' : 'var(--color-background-popover, #ffffff)',
          color: isDark ? 'var(--color-text-primary, #f1f5f4)' : 'var(--color-text-primary, #1f2422)',
          border: `1px solid ${isDark ? 'var(--color-border-emphasized, #2d423e)' : 'var(--color-border, #e2e8e6)'}`,
          boxShadow: isDark ? '0 24px 60px rgba(0, 0, 0, 0.6)' : '0 24px 60px rgba(15, 23, 42, 0.18)',
          overflow: 'hidden',
        }}
      >
        <HStack justify="between" align="center" padding={4}>
          <HStack gap={2} align="center">
            <History size={18} />
            <Heading level={3} style={{ letterSpacing: '-0.018em' }}>
              수동 변경 내역 모음
            </Heading>
            <Badge label={`${items.length}건`} variant="info" />
          </HStack>
          <IconButton
            label="닫기"
            icon={<X size={16} />}
            variant="ghost"
            size="sm"
            onClick={onClose}
          />
        </HStack>

        <Divider />

        <div style={{ overflowY: 'auto', padding: 16, flex: 1 }}>
          {items.length === 0 ? (
            <EmptyState
              icon={<History size={28} />}
              title="수동으로 변경한 내역이 없습니다"
              description="검토함 완납 반영, 회비 제외, 단원 강제 조정, 카테고리 수정 등을 진행하면 이곳에 모두 모아집니다."
              isCompact
            />
          ) : (
            <VStack gap={4}>
              {Array.from(grouped.entries()).map(([sectionTitle, list]) => (
                <VStack key={sectionTitle} gap={2}>
                  <HStack gap={1.5} align="center">
                    <Text type="label" weight="bold" color="secondary">
                      {sectionTitle}
                    </Text>
                    <Badge label={`${list.length}`} variant="neutral" />
                  </HStack>
                  <VStack gap={1.5}>
                    {list.map((it) => (
                      <HStack
                        key={it.id}
                        justify="between"
                        align="center"
                        gap={2}
                        style={{
                          padding: '10px 12px',
                          borderRadius: 10,
                          border: `1px solid ${isDark ? 'var(--color-border, #283a37)' : 'var(--color-border, #e5ebe8)'}`,
                          background: isDark
                            ? 'var(--color-background-muted, #1f2e2b)'
                            : 'var(--color-background-muted, #f8faf9)',
                        }}
                      >
                        <VStack gap={0.5} style={{ minWidth: 0, flex: 1 }}>
                          <HStack gap={1.5} align="center" wrap="wrap">
                            <Token label={it.badge} color={it.badgeColor} size="sm" />
                            <Text weight="semibold" size="sm">
                              {it.title}
                            </Text>
                          </HStack>
                          {it.detail && (
                            <Text type="supporting" color="secondary" size="xsm" hasTabularNumbers>
                              {it.detail}
                            </Text>
                          )}
                        </VStack>
                        <Button
                          label="되돌리기"
                          variant="ghost"
                          size="sm"
                          icon={<RotateCcw size={13} />}
                          onClick={it.onUndo}
                        />
                      </HStack>
                    ))}
                  </VStack>
                </VStack>
              ))}
            </VStack>
          )}
        </div>

        <Divider />

        <HStack justify="between" align="center" paddingInline={4} paddingBlock={3}>
          <Text type="supporting" color="secondary" size="xsm">
            개별 항목만 되돌리거나 ESC로 닫을 수 있습니다.
          </Text>
          <Button label="닫기" variant="secondary" size="sm" onClick={onClose} />
        </HStack>
      </div>
    </div>
  );
}
