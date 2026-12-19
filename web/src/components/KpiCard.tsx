import type { KeyboardEvent, ReactNode } from 'react';
import NumberFlow from '@number-flow/react';
import { motion } from 'motion/react';
import { Card } from '@astryxdesign/core/Card';
import { HStack } from '@astryxdesign/core/HStack';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';

export interface KpiCardProps {
  label: string;
  value: string;
  /** 숫자를 전달하면 NumberFlow 롤링 애니메이션이 적용됩니다. */
  numericValue?: number;
  prefix?: string;
  suffix?: string;
  showSign?: boolean;
  subtext?: string;
  accent?: 'default' | 'accent' | 'success' | 'warning' | 'error';
  icon?: ReactNode;
  /** 클릭 시 관련 섹션으로 이동(필터·스크롤) */
  onClick?: () => void;
  /** 그리드 마지막 고아 카드를 전체 폭으로 확장 */
  isWide?: boolean;
  progress?: {
    value: number;
    max: number;
    label: string;
    variant?: 'accent' | 'success' | 'warning' | 'error' | 'neutral';
  };
}

export function KpiCard({
  label,
  value,
  numericValue,
  prefix,
  suffix,
  showSign,
  subtext,
  accent = 'default',
  icon,
  progress,
  onClick,
  isWide,
}: KpiCardProps) {
  const dotVariant =
    accent === 'success'
      ? 'success'
      : accent === 'warning'
        ? 'warning'
        : accent === 'error'
          ? 'error'
          : accent === 'accent'
            ? 'accent'
            : undefined;

  const card = (
    <Card padding={4} elevation="low">
      <VStack gap={2} justify="between" height="100%">
        <HStack justify="between" align="center" gap={2}>
          <HStack gap={1.5} align="center">
            {dotVariant && <StatusDot variant={dotVariant} label={label} />}
            <Text type="label" color="secondary" weight="medium">
              {label}
            </Text>
          </HStack>
          {icon}
        </HStack>

        <Text
          type="large"
          size="xl"
          weight="bold"
          color={accent === 'accent' || accent === 'success' ? 'accent' : 'primary'}
          hasTabularNumbers
        >
          {numericValue !== undefined ? (
            <NumberFlow
              value={numericValue}
              locales="ko-KR"
              prefix={prefix}
              suffix={suffix}
              format={showSign ? { signDisplay: 'exceptZero' } : undefined}
            />
          ) : (
            value
          )}
        </Text>

        {progress && (
          <ProgressBar
            label={progress.label}
            value={progress.value}
            max={progress.max || 100}
            isLabelHidden
            variant={progress.variant ?? 'accent'}
          />
        )}

        {subtext && (
          <Text type="supporting" color="secondary" hasTabularNumbers>
            {subtext}
          </Text>
        )}
      </VStack>
    </Card>
  );

  if (!onClick && !isWide) {
    return (
      <motion.div
        style={{ height: '100%' }}
        whileHover={{ y: -1 }}
        transition={{ type: 'spring', stiffness: 450, damping: 30 }}
      >
        {card}
      </motion.div>
    );
  }

  return (
    <motion.div
      whileHover={onClick ? { y: -2, scale: 1.008 } : { y: -1 }}
      whileTap={onClick ? { scale: 0.985 } : undefined}
      transition={{ type: 'spring', stiffness: 460, damping: 28 }}
      style={{
        height: '100%',
        gridColumn: isWide ? '1 / -1' : undefined,
        cursor: onClick ? 'pointer' : undefined,
      }}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (e: KeyboardEvent) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
    >
      {card}
    </motion.div>
  );
}
