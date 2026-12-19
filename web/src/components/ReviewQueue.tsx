import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { HStack } from '@astryxdesign/core/HStack';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import { VStack } from '@astryxdesign/core/VStack';
import { Check, EyeOff, ShieldAlert, UserCheck } from 'lucide-react';
import { fmtKRW } from '../api';
import type { ReviewTxRow } from '../types';

interface ReviewItemProps {
  row: ReviewTxRow;
  memberOptions: string[];
  defaultRecognizedAmount: (member: string, txAmount: number) => number;
  ignoreLabel: string;
  amountLabel: string;
  onConfirmLink: (txId: number, member: string, amount: number) => Promise<void>;
  onIgnore: (txId: number) => Promise<void>;
}

function ReviewItemRow({
  row,
  memberOptions,
  defaultRecognizedAmount,
  ignoreLabel,
  amountLabel,
  onConfirmLink,
  onIgnore,
}: ReviewItemProps) {
  const estimated = String(row.추정단원 ?? '')
    .split(',')[0]
    .trim();
  const initialMember = memberOptions.includes(estimated) ? estimated : '';
  const [selectedMember, setSelectedMember] = useState<string>(initialMember);
  const [recAmount, setRecAmount] = useState<number>(() =>
    defaultRecognizedAmount(initialMember, Number(row.입금액)),
  );
  const [busy, setBusy] = useState(false);

  const handleMemberChange = (val: string | null) => {
    const next = val ?? '';
    setSelectedMember(next);
    setRecAmount(defaultRecognizedAmount(next, Number(row.입금액)));
  };

  const handleConfirm = async () => {
    if (!selectedMember) return;
    setBusy(true);
    try {
      await onConfirmLink(row.tx_id, selectedMember, recAmount);
    } finally {
      setBusy(false);
    }
  };

  const handleIgnore = async () => {
    setBusy(true);
    try {
      await onIgnore(row.tx_id);
    } finally {
      setBusy(false);
    }
  };

  const selectorOpts = memberOptions.map((m) => ({ value: m, label: m }));

  return (
    <Card padding={3} variant="default">
      <HStack gap={3} align="end" justify="between" wrap="wrap">
        <VStack gap={1.5} style={{ flex: '1 1 280px', minWidth: 240 }}>
          <HStack gap={2} align="center" wrap="wrap">
            <Text weight="semibold" color="primary">
              {String(row.기재내용)}
            </Text>
            <Text weight="bold" color="accent" hasTabularNumbers>
              {fmtKRW(Number(row.입금액))}
            </Text>
            <Text type="supporting" color="secondary" hasTabularNumbers>
              {String(row.거래일시)}
            </Text>
          </HStack>
          <HStack gap={1.5} align="center" wrap="wrap">
            <Token label={String(row.격리사유)} color="orange" size="sm" />
            {row.메모 ? <Token label={`메모: ${String(row.메모)}`} color="gray" size="sm" /> : null}
          </HStack>
        </VStack>

        <HStack gap={2} align="end" wrap="wrap">
          <Selector
            label="완납 처리할 단원"
            placeholder="단원 검색·선택"
            options={selectorOpts}
            value={selectedMember || undefined}
            onChange={handleMemberChange}
            hasSearch
            searchPlaceholder="이름 검색..."
            size="sm"
            width={185}
          />
          <NumberInput
            label={amountLabel}
            value={recAmount}
            onChange={(v) => setRecAmount(Math.max(0, v))}
            min={0}
            step={1000}
            units="원"
            isIntegerOnly
            size="sm"
            width={145}
          />
          <HStack gap={1.5} align="center">
            <Button
              label="완납 반영"
              variant="secondary"
              size="sm"
              icon={<Check size={14} />}
              isDisabled={!selectedMember || busy}
              isLoading={busy}
              onClick={handleConfirm}
            />
            <Button
              label={ignoreLabel}
              variant="ghost"
              size="sm"
              icon={<EyeOff size={14} />}
              isDisabled={busy}
              onClick={handleIgnore}
            />
          </HStack>
        </HStack>
      </HStack>
    </Card>
  );
}

export interface ReviewQueueProps {
  contextKey?: string;
  reviewRows: ReviewTxRow[];
  unpaidMembers: string[];
  allMembers: string[];
  defaultRecognizedAmount: (member: string, txAmount: number) => number;
  ignoreLabel: string;
  amountLabel: string;
  p1BannerTitle?: string;
  p1BannerDesc?: string;
  onConfirmLink: (txId: number, member: string, amount: number) => Promise<void>;
  onIgnore: (txId: number) => Promise<void>;
  onBulkIgnore?: (txIds: number[]) => Promise<void>;
}

export function ReviewQueue({
  contextKey = 'default',
  reviewRows,
  unpaidMembers,
  allMembers,
  defaultRecognizedAmount,
  ignoreLabel,
  amountLabel,
  p1BannerTitle,
  p1BannerDesc,
  onConfirmLink,
  onIgnore,
  onBulkIgnore,
}: ReviewQueueProps) {
  if (!reviewRows.length) return null;

  const memberOptions = [
    ...unpaidMembers,
    ...allMembers.filter((m) => !unpaidMembers.includes(m)),
  ];

  const p1Rows = reviewRows.filter((r) => r.우선순위 === '1순위(단원)');
  const p2Rows = reviewRows.filter((r) => r.우선순위 !== '1순위(단원)');

  return (
    <VStack gap={3}>
      {p1Rows.length > 0 && (
        <Banner
          status="warning"
          icon={<ShieldAlert size={18} />}
          title={p1BannerTitle ?? `필수 확인 예외 ${p1Rows.length}건`}
          description={
            p1BannerDesc ??
            '합산 입금, 중복 입금, 또는 단원 메모 충돌이 감지되었습니다. 확인 후 완납 반영하거나 제외해 주세요.'
          }
          collapsible={{ defaultIsOpen: true }}
        >
          <VStack gap={2}>
            <AnimatePresence initial={false} mode="popLayout">
              {p1Rows.map((row) => (
                <motion.div
                  key={`${contextKey}_${row.tx_id}`}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, x: 24, scale: 0.97 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                >
                  <ReviewItemRow
                    row={row}
                    memberOptions={memberOptions}
                    defaultRecognizedAmount={defaultRecognizedAmount}
                    ignoreLabel={ignoreLabel}
                    amountLabel={amountLabel}
                    onConfirmLink={onConfirmLink}
                    onIgnore={onIgnore}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </VStack>
        </Banner>
      )}

      {p2Rows.length > 0 && (
        <Card padding={3} variant="muted">
          <Collapsible
            defaultIsOpen={p1Rows.length === 0 && p2Rows.length <= 5}
            trigger={
              <HStack gap={2} align="center" justify="between" width="100%">
                <HStack gap={2} align="center">
                  <UserCheck size={16} />
                  <Text weight="semibold">
                    외부·후원 추정 입금 {p2Rows.length}건
                  </Text>
                  <Text type="supporting" color="secondary">
                    명단 미일치 — 미표기 OB 후원 또는 부모님 대납 확인
                  </Text>
                </HStack>
              </HStack>
            }
          >
            <VStack gap={2} paddingBlockStart={3}>
              {onBulkIgnore && (
                <>
                  <HStack justify="end">
                    <Button
                      label={`외부·후원 추정 ${p2Rows.length}건 전체 ${ignoreLabel}`}
                      variant="secondary"
                      size="sm"
                      icon={<EyeOff size={14} />}
                      onClick={() => onBulkIgnore(p2Rows.map((r) => r.tx_id))}
                    />
                  </HStack>
                  <Divider />
                </>
              )}
              <AnimatePresence initial={false} mode="popLayout">
                {p2Rows.map((row) => (
                  <motion.div
                    key={`${contextKey}_${row.tx_id}`}
                    layout
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, x: 24, scale: 0.97 }}
                    transition={{ duration: 0.18, ease: 'easeOut' }}
                  >
                    <ReviewItemRow
                      row={row}
                      memberOptions={memberOptions}
                      defaultRecognizedAmount={defaultRecognizedAmount}
                      ignoreLabel={ignoreLabel}
                      amountLabel={amountLabel}
                      onConfirmLink={onConfirmLink}
                      onIgnore={onIgnore}
                    />
                  </motion.div>
                ))}
              </AnimatePresence>
            </VStack>
          </Collapsible>
        </Card>
      )}
    </VStack>
  );
}
