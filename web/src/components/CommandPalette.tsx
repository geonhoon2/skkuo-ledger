import { useEffect, useState } from 'react';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  ClipboardCheck,
  ExternalLink,
  FileSpreadsheet,
  Moon,
  RotateCcw,
  Search,
  Sparkles,
  Sun,
  Tent,
  Upload,
} from 'lucide-react';
import { api, fmtKRW } from '../api';
import type { AppStatePayload, RawTxRow } from '../types';

export type NavTab = 'dues' | 'music_camp' | 'ledger' | 'search';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  appState: AppStatePayload;
  colorMode: 'light' | 'dark';
  manualTotal: number;
  onNavigate: (tab: NavTab) => void;
  onJumpToSearch: (query: string) => void;
  onToggleColorMode: () => void;
  onModeChange: (mode: 'real' | 'sample') => void;
  onTriggerBankUpload: () => void;
  onTriggerRosterUpload: () => void;
  onResetWork: () => void;
}

const ITEM_STYLE = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '10px',
  padding: '9px 12px',
  borderRadius: '8px',
  cursor: 'pointer',
  fontSize: '0.875rem',
  color: 'var(--color-text-primary)',
  transition: 'background-color 120ms ease',
} as const;

export function CommandPalette({
  open,
  onOpenChange,
  appState,
  colorMode,
  manualTotal,
  onNavigate,
  onJumpToSearch,
  onToggleColorMode,
  onModeChange,
  onTriggerBankUpload,
  onTriggerRosterUpload,
  onResetWork,
}: CommandPaletteProps) {
  const [search, setSearch] = useState('');
  const [txHits, setTxHits] = useState<RawTxRow[]>([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) {
      setSearch('');
      setTxHits([]);
      return;
    }
    const trimmed = search.trim();
    if (!appState.bank.loaded || !trimmed) {
      setTxHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const numericOnly = trimmed.replace(/[,원\s]/g, '');
      const isAmount = /^\d{3,}$/.test(numericOnly);
      api
        .searchTransactions({
          query: isAmount ? '' : trimmed,
          amount: isAmount ? Number(numericOnly) : 0,
          direction: 'all',
        })
        .then((res) => {
          if (!cancelled) setTxHits(res.rows.slice(0, 7));
        })
        .catch(() => {
          if (!cancelled) setTxHits([]);
        });
    }, 100);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, search, appState.bank.loaded]);

  const runAndClose = (fn: () => void) => {
    onOpenChange(false);
    fn();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="cmdk-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={() => onOpenChange(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            backgroundColor: 'rgba(15, 23, 20, 0.45)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            paddingTop: 'min(14vh, 110px)',
            paddingInline: '16px',
          }}
        >
          <motion.div
            key="cmdk-dialog"
            initial={{ opacity: 0, scale: 0.96, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -6 }}
            transition={{ type: 'spring', stiffness: 460, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: '580px',
              backgroundColor:
                colorMode === 'dark'
                  ? 'var(--color-background-popover, #1B2727)'
                  : 'var(--color-background-popover, #FFFFFF)',
              color:
                colorMode === 'dark'
                  ? 'var(--color-text-primary, #EDF5F4)'
                  : 'var(--color-text-primary, #231F20)',
              borderRadius: '14px',
              border: '1px solid var(--color-border-emphasized, rgba(128,128,128,0.28))',
              boxShadow:
                colorMode === 'dark'
                  ? '0 24px 64px rgba(0, 0, 0, 0.65)'
                  : '0 24px 64px rgba(0, 0, 0, 0.24)',
              overflow: 'hidden',
            }}
          >
            <style>{`
              [cmdk-item][data-selected="true"] {
                background-color: var(--color-accent-muted, rgba(0, 167, 157, 0.16)) !important;
              }
              [cmdk-group-heading] {
                font-size: 0.72rem;
                font-weight: 600;
                letter-spacing: 0.02em;
                color: var(--color-text-secondary, #6b7280);
                padding: 8px 12px 4px;
              }
            `}</style>
            <Command label="SKKUO 빠른 명령 및 거래 검색" shouldFilter={true}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  padding: '12px 16px',
                  borderBottom: '1px solid var(--color-border, rgba(128,128,128,0.2))',
                }}
              >
                <Search size={17} style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }} />
                <Command.Input
                  autoFocus
                  value={search}
                  onValueChange={setSearch}
                  placeholder="입금자명·금액(예: 50000) 또는 이동할 메뉴 검색..."
                  style={{
                    width: '100%',
                    border: 'none',
                    outline: 'none',
                    background: 'transparent',
                    fontSize: '0.95rem',
                    color: 'var(--color-text-primary)',
                  }}
                />
                <kbd
                  style={{
                    fontSize: '0.7rem',
                    padding: '2px 6px',
                    borderRadius: '5px',
                    border: '1px solid var(--color-border-emphasized, rgba(128,128,128,0.3))',
                    color: 'var(--color-text-secondary)',
                    fontFamily: 'inherit',
                    flexShrink: 0,
                  }}
                >
                  ESC
                </kbd>
              </div>

              <Command.List
                style={{
                  maxHeight: '380px',
                  overflowY: 'auto',
                  padding: '6px',
                }}
              >
                <Command.Empty
                  style={{
                    padding: '24px 16px',
                    textAlign: 'center',
                    fontSize: '0.85rem',
                    color: 'var(--color-text-secondary)',
                  }}
                >
                  일치하는 명령이나 거래내역이 없습니다.
                </Command.Empty>

                {txHits.length > 0 && (
                  <Command.Group heading={`거래내역 즉시 조회 (${txHits.length}건)`}>
                    {txHits.map((tx) => {
                      const isDeposit = tx.deposit > 0;
                      const amt = isDeposit ? tx.deposit : tx.withdrawal;
                      return (
                        <Command.Item
                          key={`tx-${tx.tx_id}`}
                          value={`tx ${tx.depositor} ${tx.memo} ${amt} ${tx.date_str}`}
                          onSelect={() => runAndClose(() => onJumpToSearch(tx.depositor || search.trim()))}
                          style={ITEM_STYLE}
                        >
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                            <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {tx.depositor || '(기재내용 없음)'}
                              {tx.memo ? ` · ${tx.memo}` : ''}
                            </span>
                            <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                              {tx.date_str}
                            </span>
                          </div>
                          <span
                            style={{
                              fontWeight: 700,
                              fontVariantNumeric: 'tabular-nums',
                              color: isDeposit ? 'var(--color-text-accent, #16a34a)' : 'var(--color-text-primary)',
                              flexShrink: 0,
                            }}
                          >
                            {isDeposit ? '+' : '-'}{fmtKRW(amt)}
                          </span>
                        </Command.Item>
                      );
                    })}
                  </Command.Group>
                )}

                {appState.bank.loaded && (
                  <Command.Group heading="페이지 이동">
                    <Command.Item
                      value="연주회비 대조 dues 회비"
                      onSelect={() => runAndClose(() => onNavigate('dues'))}
                      style={ITEM_STYLE}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <ClipboardCheck size={15} /> 연주회비 대조
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>1·2·3차 정산</span>
                    </Command.Item>
                    <Command.Item
                      value="뮤직캠프 차등정산 music camp 뮤캠"
                      onSelect={() => runAndClose(() => onNavigate('music_camp'))}
                      style={ITEM_STYLE}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Tent size={15} /> 뮤직캠프 차등정산
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>개인별 1원 대조</span>
                    </Command.Item>
                    <Command.Item
                      value="수입 지출 결산 ledger 후원 보고서"
                      onSelect={() => runAndClose(() => onNavigate('ledger'))}
                      style={ITEM_STYLE}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <BarChart3 size={15} /> 수입·지출 결산
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>카테고리·엑셀</span>
                    </Command.Item>
                    <Command.Item
                      value="거래내역 원본 검색 search 조회"
                      onSelect={() => runAndClose(() => onNavigate('search'))}
                      style={ITEM_STYLE}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Search size={15} /> 거래내역 원본 검색
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>전체 내역</span>
                    </Command.Item>
                  </Command.Group>
                )}

                <Command.Group heading="빠른 작업">
                  <Command.Item
                    value="우리은행 기업뱅킹 기업로그인 사이트 바로가기 woori nbi"
                    onSelect={() =>
                      runAndClose(() =>
                        window.open('https://nbi.wooribank.com/nbi/Dream?withyou=BILGN0008', '_blank', 'noopener,noreferrer'),
                      )
                    }
                    style={ITEM_STYLE}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <ExternalLink size={15} /> 우리은행 기업로그인 열기
                    </span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>nbi.wooribank.com</span>
                  </Command.Item>
                  <Command.Item
                    value="우리은행 거래내역 업로드 파일 올리기"
                    onSelect={() => runAndClose(onTriggerBankUpload)}
                    style={ITEM_STYLE}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Upload size={15} /> 우리은행 거래내역 엑셀 올리기
                    </span>
                  </Command.Item>
                  <Command.Item
                    value="단원 명단 엑셀 업로드 파일 올리기"
                    onSelect={() => runAndClose(onTriggerRosterUpload)}
                    style={ITEM_STYLE}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <FileSpreadsheet size={15} /> 단원 명단 엑셀 올리기
                    </span>
                  </Command.Item>
                  {appState.sample_available && (
                    <Command.Item
                      value="샘플 체험 실제 파일 모드 전환"
                      onSelect={() =>
                        runAndClose(() =>
                          onModeChange(appState.data_mode === 'sample' ? 'real' : 'sample'),
                        )
                      }
                      style={ITEM_STYLE}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <Sparkles size={15} />
                        {appState.data_mode === 'sample' ? '실제 파일 모드로 전환' : '익명 샘플 체험 켜기'}
                      </span>
                    </Command.Item>
                  )}
                  <Command.Item
                    value="다크 모드 라이트 모드 테마 전환"
                    onSelect={() => runAndClose(onToggleColorMode)}
                    style={ITEM_STYLE}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      {colorMode === 'light' ? <Moon size={15} /> : <Sun size={15} />}
                      {colorMode === 'light' ? '다크 모드로 전환' : '라이트 모드로 전환'}
                    </span>
                  </Command.Item>
                  {manualTotal > 0 && (
                    <Command.Item
                      value="수동 반영 기록 초기화 reset"
                      onSelect={() => runAndClose(onResetWork)}
                      style={ITEM_STYLE}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <RotateCcw size={15} /> 수동 반영 기록 초기화 ({manualTotal}건)
                      </span>
                    </Command.Item>
                  )}
                </Command.Group>
              </Command.List>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '8px 14px',
                  borderTop: '1px solid var(--color-border, rgba(128,128,128,0.2))',
                  fontSize: '0.72rem',
                  color: 'var(--color-text-secondary)',
                }}
              >
                <span>↑↓ 이동 · Enter 선택</span>
                <span>입금자명 또는 숫자(금액) 입력 시 실시간 조회</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
