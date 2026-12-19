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
  /** 페이지 핵심 1개 지표에만 사용하는 SKKUO 단색 솔리드 포인트 스타일 */
  featured?: boolean;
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
  featured = false,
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

  const valueNode =
    numericValue !== undefined ? (
      <NumberFlow
        value={numericValue}
        locales="ko-KR"
        prefix={prefix}
        suffix={suffix}
        format={showSign ? { signDisplay: 'exceptZero' } : undefined}
      />
    ) : (
      value
    );

  const featuredSurfaceStyle = featured
    ? {
        backgroundColor: 'var(--color-accent)',
        color: 'var(--color-on-accent)',
        borderColor: 'var(--color-accent)',
        boxShadow: '0 8px 24px -8px color-mix(in srgb, var(--color-accent) 42%, transparent)',
      }
    : accent === 'error'
      ? {
          borderColor: 'color-mix(in srgb, var(--color-error, #dc2626) 35%, var(--color-border))',
          backgroundColor: 'color-mix(in srgb, var(--color-error, #dc2626) 4%, var(--color-background-card))',
        }
      : accent === 'warning'
        ? {
            borderColor: 'color-mix(in srgb, var(--color-warning, #d97706) 38%, var(--color-border))',
            backgroundColor: 'color-mix(in srgb, var(--color-warning, #d97706) 4%, var(--color-background-card))',
          }
        : undefined;

  const card = (
    <Card padding={4} elevation="low" style={featuredSurfaceStyle}>
      <VStack gap={2} justify="between" height="100%">
        <HStack justify="between" align="center" gap={2}>
          <HStack gap={1.5} align="center">
            {!featured && dotVariant && <StatusDot variant={dotVariant} label={label} />}
            <Text
              type="supporting"
              weight="semibold"
              style={{
                fontSize: '0.75rem',
                letterSpacing: '0.02em',
                color: featured ? 'var(--color-on-accent)' : 'var(--color-text-secondary)',
                opacity: featured ? 0.86 : 1,
              }}
            >
              {label}
            </Text>
          </HStack>
          {icon && (
            <span
              style={{
                display: 'inline-flex',
                color: featured ? 'var(--color-on-accent)' : 'var(--color-text-secondary)',
                opacity: featured ? 0.85 : 0.8,
              }}
            >
              {icon}
            </span>
          )}
        </HStack>

        <Text
          weight="bold"
          hasTabularNumbers
          style={{
            fontSize: featured ? '1.85rem' : '1.7rem',
            fontWeight: 800,
            lineHeight: 1.12,
            letterSpacing: '-0.03em',
            color: featured
              ? 'var(--color-on-accent)'
              : accent === 'accent' || accent === 'success'
                ? 'var(--color-text-accent)'
                : accent === 'error'
                  ? 'var(--color-text-error, var(--color-error, #dc2626))'
                  : 'var(--color-text-primary)',
          }}
        >
          {valueNode}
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
          <Text
            type="supporting"
            hasTabularNumbers
            style={{
              fontSize: '0.78rem',
              lineHeight: 1.35,
              color: featured ? 'var(--color-on-accent)' : 'var(--color-text-secondary)',
              opacity: featured ? 0.88 : 1,
            }}
          >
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
